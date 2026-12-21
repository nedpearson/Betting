"""Offline checks for source time, contract direction and isolated SQLite forecasts."""

import math
from datetime import UTC, datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy import select

from boi.agents.forecaster import QuantitativeForecastingAgent
from boi.db import Database, ForecastRecord, MarketRecord
from boi.events import EventBus
from boi.external.crypto import CryptoIntelligenceEngine, CryptoState


@pytest.fixture
def engine(monkeypatch):
    monkeypatch.setattr("boi.external.crypto.httpx.AsyncClient", lambda **kwargs: AsyncMock())
    eng = CryptoIntelligenceEngine()
    eng.states["BTC"] = CryptoState("BTC", 100000, 99999, 100001, 0.55, [], datetime.now(UTC))
    return eng


def test_threshold_directions_and_both_range_bounds(engine):
    close = datetime.now(UTC) + timedelta(minutes=15)

    def evaluate(kind, strike=100100, cap=None):
        return engine.evaluate_contract("BTC", strike, kind, close, cap)

    above = evaluate("greater")
    assert above[0] == pytest.approx(0.37023, abs=0.0001)
    assert evaluate("greater_or_equal") == pytest.approx(above, abs=0.00001)
    for kind in ("less", "less_or_equal"):
        below = evaluate(kind)
        assert below == pytest.approx((1 - above[0], 1 - above[2], 1 - above[1]), abs=0.00001)
    point, low, high = evaluate("between", cap=100200)
    assert low < point < high
    assert point == pytest.approx(above[0] - evaluate("greater", 100200)[0], abs=0.00001)
    for cap in (None, 100100, 100050, math.nan, math.inf):
        assert evaluate("between", cap=cap) is None
    for strike in (False, 0, -1, math.inf, math.nan):
        assert evaluate("greater", strike) is None
    assert evaluate("unknown") is None


def test_expired_or_unverifiable_times_never_imply_settlement(engine):
    now = datetime.now(UTC)
    for close in (now, now - timedelta(minutes=1), now.replace(tzinfo=None) + timedelta(days=1), None):
        assert engine.evaluate_contract("BTC", 99999, "less", close) is None
    for source in (now - timedelta(seconds=30), now + timedelta(minutes=1), now.replace(tzinfo=None)):
        engine.states["BTC"].last_update_utc = source
        assert engine.evaluate_contract("BTC", 99999, "less", now + timedelta(minutes=15)) is None


async def test_tick_time_drives_freshness_and_volatility_and_duplicate_ticks_do_not_reweight(engine):
    first = datetime.now(UTC) - timedelta(seconds=23)
    response = Mock()
    engine._http.get.return_value = response
    for i in range(10):
        price = 100000 * math.exp(0.00017 * i)
        time = first + timedelta(seconds=i * 2)
        data = {"time": time.isoformat(), "price": str(price), "bid": str(price - 1), "ask": str(price + 1)}
        response.json.return_value = data
        current = await engine.poll_spot()
        assert current.last_update_utc == engine.health.last_source_ts == time
    assert current.daily_vol == pytest.approx(0.00017 * math.sqrt(365.25 * 86400 / 2))
    assert (await engine.poll_spot()).recent_prices == current.recent_prices
    for bad in (
        {"time": first.isoformat()},
        {"time": None},
        {"time": time.replace(tzinfo=None).isoformat()},
        {"time": (time + timedelta(hours=1)).isoformat()},
        {"time": (time - timedelta(hours=1)).isoformat()},
        {"price": "NaN"},
        {"price": "99999"},
    ):
        response.json.return_value = {**data, **bad}
        assert await engine.poll_spot() is None
        assert "BTC" not in engine.states
        response.json.return_value = data
        assert (await engine.poll_spot()).recent_prices == current.recent_prices


async def test_sqlite_exchange_offset_recovery_and_isolated_bad_market(engine, monkeypatch):
    db = Database("sqlite+aiosqlite:///:memory:")
    await db.create_all()
    agent = QuantitativeForecastingAgent(EventBus(), db, {}, None, engine, None)
    close = datetime.now(timezone(timedelta(hours=-6))) + timedelta(minutes=15)

    def market(ticker, kind, **params):
        return MarketRecord(
            ticker=ticker,
            title=ticker,
            series_ticker="KXBTC",
            event_ticker="KXBTC-TEST",
            close_time=close,
            status="active",
            raw={"strike_type": kind, "close_time": close.isoformat(), **params},
        )

    try:
        async with db.session() as session:
            session.add_all(
                [
                    market("BAD", "greater", floor_strike=100100),
                    market("RANGE", "between", floor_strike="100100", cap_strike="100200"),
                    market("LOW", "less_or_equal", cap_strike=100100),
                    market("INCOMPLETE", "between", floor_strike=100100),
                    market(
                        "WRONG_TIME", "greater", floor_strike=100100, close_time=datetime.now(UTC).isoformat()
                    ),
                    market(
                        "NO_ZONE",
                        "greater",
                        floor_strike=100100,
                        close_time=close.replace(tzinfo=None).isoformat(),
                    ),
                ]
            )
            await session.commit()
        agent.books["BAD"] = Mock()
        agent.books["BAD"].get_snapshot.side_effect = ValueError("broken book")
        agent.latest_forecasts["BAD"] = object()
        agent.latest_forecasts["MISSING"] = object()

        async def finish(_):
            agent._running = False

        monkeypatch.setattr("boi.agents.forecaster.asyncio.sleep", finish)
        agent._running = True
        await agent._forecast_loop()
        assert agent.errors_count == 1
        assert set(agent.latest_forecasts) == {"RANGE", "LOW"}
        assert agent.latest_forecasts["LOW"].p_yes > 0.5
        async with db.session() as session:
            saved = (
                await session.scalars(select(ForecastRecord).where(ForecastRecord.ticker == "RANGE"))
            ).one()
            assert saved.p_yes == pytest.approx(0.11581, abs=0.0001)
            assert saved.inputs["cap_strike"] == 100200 and saved.inputs["floor_strike"] == 100100
            assert saved.inputs["exp_time"] == close.isoformat()
            assert saved.inputs["spot_as_of"] == engine.states["BTC"].last_update_utc.isoformat()
            assert saved.model_version == "1.1.0"
            original = await session.get(MarketRecord, "RANGE")
            assert original.close_time.tzinfo is None
        engine.states.clear()
        assert await agent.forecast_market(original) is None
        assert "RANGE" not in agent.latest_forecasts
    finally:
        await db.close()
