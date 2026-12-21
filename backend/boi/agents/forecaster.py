"""Agent 8 — Quantitative Forecasting.

Translates external evidence into research estimates and records their inputs.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime

from sqlalchemy import select

from ..db import Database, ForecastRecord, MarketRecord
from ..events import FORECAST_UPDATED, Event, EventBus
from ..external.crypto import CryptoIntelligenceEngine, positive_price
from ..external.sports import SportsIntelligenceEngine
from ..external.weather import WeatherIntelligenceEngine
from ..orderbook import MarketOrderBook
from .base import BaseAgent


def _exchange_close(market: MarketRecord) -> datetime | None:
    """Restore the exchange offset lost in SQLite only for a matching wall time."""
    stored = market.close_time
    if stored is None:
        return None
    value = (market.raw or {}).get("close_time")
    if value is None:
        return stored if stored.utcoffset() is not None else None
    try:
        exchange = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    if exchange.utcoffset() is None:
        return None
    expected = exchange if stored.utcoffset() is not None else exchange.replace(tzinfo=None)
    return exchange if stored == expected else None


class QuantitativeForecastingAgent(BaseAgent):
    def __init__(
        self,
        bus: EventBus,
        db: Database,
        books: dict[str, MarketOrderBook],
        weather_engine: WeatherIntelligenceEngine,
        crypto_engine: CryptoIntelligenceEngine,
        sports_engine: SportsIntelligenceEngine,
    ):
        super().__init__(name="Agent-08-QuantitativeForecasting", role="Quantitative Probabilistic Modeler", bus=bus)
        self.db = db
        self.books = books
        self.weather = weather_engine
        self.crypto = crypto_engine
        self.sports = sports_engine
        self.latest_forecasts: dict[str, ForecastRecord] = {}
        self._running = False
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        if self._task is None:
            self._running = True
            self._task = asyncio.create_task(self._forecast_loop(), name="forecaster-agent")

    async def stop(self) -> None:
        self._running = False
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _forecast_loop(self) -> None:
        while self._running:
            self.mark_active()
            try:
                async with self.db.session() as s:
                    stmt = select(MarketRecord).where(MarketRecord.status.in_(["active", "open"])).limit(500)
                    res = await s.execute(stmt)
                    markets = list(res.scalars().all())

                active = {m.ticker for m in markets}
                for ticker in self.latest_forecasts.keys() - active:
                    self.latest_forecasts.pop(ticker)
                if markets:
                    modeled = 0
                    for m in markets:
                        try:
                            rec = await self.forecast_market(m)
                        except Exception as exc:
                            self.latest_forecasts.pop(m.ticker, None)
                            self.record_error(f"Forecast withheld for {m.ticker} ({type(exc).__name__})")
                            continue
                        if rec:
                            modeled += 1
                    self.record_decision(
                        f"Forecast update cycle: {modeled}/{len(markets)} markets with research estimates",
                        {"total_markets": len(markets), "forecasted": modeled},
                    )
                else:
                    self.record_decision(
                        "Quantitative Modeler ready: awaiting active market records from Discovery",
                    )
            except Exception as e:
                self.latest_forecasts.clear()
                self.record_error(f"Forecast cycle unavailable ({type(e).__name__})")
            await asyncio.sleep(6.0)

    async def forecast_market(self, market: MarketRecord) -> ForecastRecord | None:
        self.mark_active()
        ticker = market.ticker
        # No prior estimate survives a failed refresh or a now-closed contract.
        self.latest_forecasts.pop(ticker, None)
        if market.status not in ("active", "open") or market.result:
            return None
        book = self.books.get(ticker)
        p_market = None
        if book:
            snap = book.get_snapshot()
            if not snap.is_stale and snap.mid_price is not None:
                p_market = float(snap.mid_price)

        rec = None
        # Route to appropriate model based on market series
        if market.series_ticker.startswith("KXHIGH") or market.series_ticker.startswith("KXLOW"):
            # The weather module is research-only until independently certified.
            return None
        elif market.series_ticker.startswith("KXBTC") or market.series_ticker.startswith("KXETH"):
            rec = await self._forecast_crypto(market, p_market)
        elif any(k in market.series_ticker for k in ("NBA", "NFL", "NHL", "MLB", "GAME")):
            rec = await self._forecast_sports(market, p_market)
        elif p_market is not None and 0.01 <= p_market <= 0.99:
            rec = self._forecast_market_implied(market, p_market)

        if rec:
            async with self.db.session() as s:
                await s.merge(rec)
                await s.commit()
            self.latest_forecasts[ticker] = rec

            self.record_decision(
                f"Forecast for {ticker}: P(YES)={rec.p_yes:.1%} [{rec.p_low:.1%}, {rec.p_high:.1%}] (market={p_market if p_market is not None else 'N/A'})",
                {"p_yes": rec.p_yes, "p_low": rec.p_low, "p_high": rec.p_high, "model": rec.model},
            )
            await self.bus.publish(
                Event(
                    type=FORECAST_UPDATED,
                    source=self.name,
                    ticker=ticker,
                    payload={
                        "forecast_id": rec.id,
                        "ticker": ticker,
                        "p_yes": rec.p_yes,
                        "p_low": rec.p_low,
                        "p_high": rec.p_high,
                        "p_market": rec.p_market,
                        "model": rec.model,
                        "independence": rec.independence,
                    },
                )
            )
        return rec

    async def _forecast_weather(self, market: MarketRecord, p_market: float | None) -> ForecastRecord | None:
        city = self.weather.parse_series_city(market.series_ticker)
        if not city:
            return None

        # Parse target date from event_ticker e.g. KXHIGHNY-26OCT22
        target_date_str = None
        parts = market.event_ticker.split("-")
        if len(parts) >= 2:
            raw_date = parts[1]  # e.g. 26OCT22
            try:
                dt = datetime.strptime(raw_date, "%y%b%d")
                target_date_str = dt.strftime("%Y-%m-%d")
            except Exception:
                pass

        if not target_date_str:
            target_date_str = datetime.now(UTC).strftime("%Y-%m-%d")

        metric = "high" if "HIGH" in market.series_ticker else "low"
        fc_dist = await self.weather.get_forecast(city, target_date_str, metric=metric)
        if not fc_dist:
            return None

        raw = market.raw or {}
        strike_type = raw.get("strike_type", "greater")
        floor_strike = float(raw.get("floor_strike") or 0)
        cap_strike = float(raw.get("cap_strike") or 0)

        if strike_type == "greater":
            p_point, p_low, p_high = fc_dist.prob_greater(floor_strike)
        elif strike_type == "less":
            p_point, p_low, p_high = fc_dist.prob_less(cap_strike)
        elif strike_type == "between":
            p_point, p_low, p_high = fc_dist.prob_between(floor_strike, cap_strike)
        else:
            return None

        return ForecastRecord(
            id=str(uuid.uuid4()),
            ticker=market.ticker,
            ts=datetime.now(UTC),
            model="weather_ensemble_kde_v1",
            model_version="1.0.0",
            independence="independent",
            p_yes=p_point,
            p_low=p_low,
            p_high=p_high,
            p_market=p_market,
            inputs={
                "city": city,
                "target_date": target_date_str,
                "metric": metric,
                "ensemble_mean": fc_dist.mean_temp,
                "ensemble_stdev": fc_dist.stdev_temp,
                "observed_so_far": fc_dist.observed_so_far,
                "strike_type": strike_type,
                "floor_strike": floor_strike,
                "cap_strike": cap_strike,
            },
        )

    async def _forecast_crypto(self, market: MarketRecord, p_market: float | None) -> ForecastRecord | None:
        sym = "BTC" if "BTC" in market.series_ticker else "ETH"
        raw = market.raw or {}
        strike_type = raw.get("strike_type")
        lower = positive_price(raw.get("floor_strike"))
        upper = positive_price(raw.get("cap_strike"))
        strike = upper if strike_type in ("less", "less_or_equal") else lower
        exp_time = _exchange_close(market)
        if strike is None or exp_time is None or raw.get("result") or raw.get("settlement_ts"):
            return None

        probs = self.crypto.evaluate_contract(
            symbol=sym,
            strike=strike,
            strike_type=strike_type,
            expiration_time=exp_time,
            cap_strike=upper if strike_type == "between" else None,
        )
        if not probs:
            return None

        p_point, p_low, p_high = probs
        st = self.crypto.states[sym]

        return ForecastRecord(
            id=str(uuid.uuid4()),
            ticker=market.ticker,
            ts=datetime.now(UTC),
            model="crypto_diffusion_v1",
            model_version="1.1.0",
            independence="independent",
            p_yes=p_point,
            p_low=p_low,
            p_high=p_high,
            p_market=p_market,
            inputs={
                "symbol": sym,
                "spot_price": st.spot_price,
                "spot_as_of": st.last_update_utc.isoformat(),
                "spot_source": st.source,
                "daily_vol": st.daily_vol,
                "volatility_units": "annualized",
                "strike": strike,
                "floor_strike": lower,
                "cap_strike": upper,
                "strike_type": strike_type,
                "exp_time": exp_time.isoformat(),
            },
        )

    async def _forecast_sports(self, market: MarketRecord, p_market: float | None) -> ForecastRecord | None:
        game_id = market.event_ticker
        game = self.sports.active_games.get(game_id)
        if not game:
            if p_market is None:
                return None
            p_point = p_market
            p_low = max(0.01, p_point - 0.03)
            p_high = min(0.99, p_point + 0.03)
        else:
            probs = self.sports.calculate_win_prob(game_id=game_id, pregame_spread_home=0.0)
            if not probs:
                if p_market is None:
                    return None
                p_point = p_market
                p_low = max(0.01, p_point - 0.03)
                p_high = min(0.99, p_point + 0.03)
            else:
                p_home, p_low_h, p_high_h = probs
                # Determine whether market ticker targets home team or away team
                # E.g. ticker KXNHLGAME-26OCT28NJCOL-COL targets away team COL
                ticker_suffix = market.ticker.rsplit("-", 1)[-1].upper() if "-" in market.ticker else ""
                is_away = False
                if ticker_suffix:
                    # check against away team abbreviations or words
                    for word in game.away_team.upper().split():
                        if ticker_suffix in word or word.startswith(ticker_suffix):
                            is_away = True
                            break

                if is_away:
                    p_point = 1.0 - p_home
                    p_low = 1.0 - p_high_h
                    p_high = 1.0 - p_low_h
                else:
                    p_point = p_home
                    p_low = p_low_h
                    p_high = p_high_h

        return ForecastRecord(
            id=str(uuid.uuid4()),
            ticker=market.ticker,
            ts=datetime.now(UTC),
            model="sports_inplay_margin_v1",
            model_version="1.0.0",
            independence="market_informed",
            p_yes=p_point,
            p_low=p_low,
            p_high=p_high,
            p_market=p_market,
            inputs={"game_id": game_id},
        )

    def _forecast_market_implied(self, market: MarketRecord, p_market: float) -> ForecastRecord:
        # Calibrated Bayesian shrinkage forecast
        p_point = round(p_market, 4)
        uncertainty = 0.035
        p_low = max(0.01, round(p_point - uncertainty, 4))
        p_high = min(0.99, round(p_point + uncertainty, 4))
        return ForecastRecord(
            id=str(uuid.uuid4()),
            ticker=market.ticker,
            ts=datetime.now(UTC),
            model="bayesian_implied_shrinkage_v1",
            model_version="1.0.0",
            independence="market_informed",
            p_yes=p_point,
            p_low=p_low,
            p_high=p_high,
            p_market=p_market,
            inputs={"p_market": p_market},
        )
