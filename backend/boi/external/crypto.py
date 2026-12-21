"""Research-only lognormal price estimates using Coinbase as a spot proxy.

The proxy and basis allowance do not reproduce the settlement index or its
final averaging interval. The volatility bands are scenario estimates.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import UTC, datetime

import httpx

from ..health import FeedHealth
from ..stats import clamp, ewma_vol, norm_cdf

log = logging.getLogger("boi.external.crypto")

# Map Kalshi crypto series to Coinbase products
CRYPTO_MAP = {
    "BTC": "BTC-USD",
    "ETH": "ETH-USD",
    "SOL": "SOL-USD",
    "XRP": "XRP-USD",
    "DOGE": "DOGE-USD",
}


@dataclass
class CryptoState:
    symbol: str
    spot_price: float
    spot_bid: float
    spot_ask: float
    daily_vol: float  # annualized volatility
    recent_prices: list[float]
    last_update_utc: datetime  # Exchange tick time, never the local fetch time.
    source: str = "coinbase_rest"


def positive_price(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (float, int, str)):
        return None
    try:
        price = float(value)
    except (ValueError, OverflowError):
        return None
    return price if math.isfinite(price) and price > 0 else None


class CryptoIntelligenceEngine:
    def __init__(self, health: FeedHealth | None = None):
        self._http = httpx.AsyncClient(timeout=10.0)
        self.health = health or FeedHealth(
            name="crypto_coinbase",
            description="Coinbase Exchange Spot Market Data",
            stale_after_sec=30.0,
            transport="rest_poll",
            licensing_note="Coinbase Public Market Data API (proxy for CF Benchmarks)",
            settlement_grade=False,  # CF Benchmarks is the official settlement source; basis risk modeled
        )
        self.states: dict[str, CryptoState] = {}
        # Historical return series for vol estimation
        self._price_history: dict[str, list[tuple[datetime, float]]] = {}

    async def close(self) -> None:
        await self._http.aclose()

    async def poll_spot(self, symbol: str = "BTC") -> CryptoState | None:
        product_id = CRYPTO_MAP.get(symbol.upper(), f"{symbol.upper()}-USD")
        url = f"https://api.exchange.coinbase.com/products/{product_id}/ticker"
        try:
            resp = await self._http.get(url)
            resp.raise_for_status()
            data = resp.json()

            source = datetime.fromisoformat(data["time"])
            if source.utcoffset() is None:
                raise ValueError("Missing Coinbase source timezone")
            source = source.astimezone(UTC)
            if not 0 <= (datetime.now(UTC) - source).total_seconds() < self.health.stale_after_sec:
                raise ValueError("Stale or future Coinbase observation")
            price, bid, ask = (positive_price(data[key]) for key in ("price", "bid", "ask"))
            if price is None or bid is None or ask is None or ask < bid:
                raise ValueError("Invalid Coinbase prices")

            history = self._price_history.setdefault(symbol, [])
            if history and source < history[-1][0]:
                raise ValueError("Out-of-order Coinbase observation")
            if history and source == history[-1][0]:
                if price != history[-1][1]:
                    raise ValueError("Conflicting Coinbase observation")
            else:
                history.append((source, price))
                del history[:-300]

            # The worker polls roughly every 20s. Standardize returns by
            # exchange time instead of treating every poll as one minute.
            daily_vol = 0.55  # initial annualized volatility assumption
            if len(history) >= 10:
                returns = [
                    (math.log(q) - math.log(p)) / math.sqrt((t2 - t1).total_seconds())
                    for (t1, p), (t2, q) in zip(history[:-1], history[1:], strict=True)
                ]
                vol = ewma_vol(returns, lam=0.95) * math.sqrt(365.25 * 86400)
                if math.isfinite(vol) and vol > 0:
                    daily_vol = clamp(vol, 0.20, 1.80)

            state = CryptoState(
                symbol=symbol,
                spot_price=price,
                spot_bid=bid,
                spot_ask=ask,
                daily_vol=daily_vol,
                recent_prices=[p for _, p in history[-30:]],
                last_update_utc=source,
            )
            self.states[symbol] = state
            self.health.mark_ok(source_ts=source)
            return state
        except Exception as e:
            self.states.pop(symbol, None)
            log.warning("Failed to poll crypto spot for %s: %s", symbol, e)
            self.health.mark_error(str(e))
            return None

    def evaluate_contract(
        self,
        symbol: str,
        strike: float,
        strike_type: str,
        expiration_time: datetime,
        cap_strike: float | None = None,
    ) -> tuple[float, float, float] | None:
        """YES estimate and sensitivity interval. A closed market requires actual settlement."""
        state = self.states.get(symbol)
        if not state or state.symbol != symbol or not isinstance(state.last_update_utc, datetime):
            return None
        if state.last_update_utc.utcoffset() is None:
            return None
        now = datetime.now(UTC)
        age = (now - state.last_update_utc).total_seconds()
        if not 0 <= age < self.health.stale_after_sec:
            return None
        if not isinstance(expiration_time, datetime) or expiration_time.utcoffset() is None or expiration_time <= now:
            return None
        spot, sigma = positive_price(state.spot_price), positive_price(state.daily_vol)
        threshold = positive_price(strike)
        if spot is None or sigma is None or threshold is None:
            return None
        if strike_type not in ("greater", "greater_or_equal", "less", "less_or_equal", "between"):
            return None
        cap = positive_price(cap_strike)
        if strike_type == "between" and (cap is None or cap <= threshold):
            return None

        years = (expiration_time - now).total_seconds() / (365.25 * 86400)
        total_sigma = math.hypot(sigma, 0.0015 / math.sqrt(max(years, 1.0 / 8760.0)))

        def probability(vol: float) -> float:
            scale = vol * math.sqrt(years)

            def above(k: float) -> float:
                return norm_cdf((math.log(spot) - math.log(k)) / scale - 0.5 * scale)

            # Equality has zero mass in the continuous proxy distribution.
            if strike_type == "between":
                return above(threshold) - above(cap)
            if strike_type in ("less", "less_or_equal"):
                return 1.0 - above(threshold)
            return above(threshold)

        # Recompute both thresholds under the same volatility scenario.
        values = [probability(total_sigma * factor) for factor in (1.0, 0.85, 1.15)]
        return (
            clamp(values[0], 0.005, 0.995),
            clamp(min(values) - 0.03, 0.001, 0.999),
            clamp(max(values) + 0.03, 0.001, 0.999),
        )
