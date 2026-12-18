from datetime import datetime
from types import SimpleNamespace

import httpx

from boi.api import create_app
from boi.db import Database, MarketRecord
from boi.orderbook import MarketOrderBook


async def test_market_list_uses_real_book_times_and_both_sides_without_fabricating_missing_quotes():
    db = Database("sqlite+aiosqlite:///:memory:")
    await db.create_all()
    close = "2099-12-19T05:00:00Z"
    try:
        async with db.session() as session:
            for ticker in ["BOOK", "EMPTY", "ABSENT"]:
                session.add(MarketRecord(
                    ticker=ticker, series_ticker="SERIES", event_ticker="EVENT", title=ticker, status="active",
                    close_time=datetime.fromisoformat(close), raw={"close_time": close} if ticker == "BOOK" else {},
                ))
            await session.commit()

        book = MarketOrderBook("BOOK")
        book.apply_snapshot(yes_bids_raw=[["0.49", "10"]], no_bids_raw=[["0.50", "12"]])
        system = SimpleNamespace(books={"BOOK": book, "EMPTY": MarketOrderBook("EMPTY")})
        config = SimpleNamespace(cors_origins="", max_rest_book_age_sec=60)
        app = create_app(system, None, db, config)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/api/markets")
            response.raise_for_status()
            rows = {item["ticker"]: item for item in response.json()["markets"]}
            good = rows["BOOK"]
            assert good["fetched_at"] == book.last_updated_utc.isoformat()
            assert good["is_stale"] is False
            assert datetime.fromisoformat(good["close_time"]) == datetime.fromisoformat(close)
            assert (good["yes_ask"], good["no_ask"], good["no_bid"]) == ("0.5000", "0.5100", "0.5000")
            for key in ["ABSENT", "EMPTY"]:
                assert rows[key]["is_stale"] is True
                assert rows[key]["fetched_at"] is rows[key]["no_bid"] is rows[key]["no_ask"] is None
                assert datetime.fromisoformat(rows[key]["close_time"]).tzinfo is None
    finally:
        await db.close()
