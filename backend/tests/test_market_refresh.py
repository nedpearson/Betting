"""Offline coverage for discovery, closure and book refresh under churn."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from boi.agents import discovery, monitor
from boi.agents.discovery import MarketDiscoveryAgent
from boi.agents.monitor import LiveMarketMonitorAgent
from boi.db import Database, MarketRecord
from boi.events import EventBus
from boi.orderbook import MarketOrderBook

TICKER = "KXBTC-TEST-A"


@pytest.fixture
async def scanner():
    db = Database("sqlite+aiosqlite:///:memory:")
    await db.create_all()
    rest = SimpleNamespace(page={"markets": [], "cursor": ""}, get_market_orderbook=AsyncMock())

    async def markets(**kwargs):
        if kwargs.get("series_ticker") != "KXBTC":
            return {"markets": [], "cursor": "more"}
        if rest.page is None:
            raise TimeoutError()
        return rest.page

    rest.get_markets = markets
    settings = SimpleNamespace(max_tracked_markets=1, max_rest_book_age_sec=600, max_market_data_age_sec=15)
    agent = MarketDiscoveryAgent(EventBus(), rest, db, {}, settings)
    try:
        yield agent
    finally:
        await agent.stop()
        await db.close()


def listing(ticker=TICKER, **changes):
    return dict(ticker=ticker, event_ticker="KXBTC-TEST", status="active", close_time="2099-01-01T00:00:00Z",
                yes_bid_dollars="0.40", no_bid_dollars="0.55") | changes


def poller(scanner):
    return LiveMarketMonitorAgent(scanner.bus, scanner.rest, scanner.db, scanner.books, scanner.settings)


async def test_discovery_requires_real_size_and_preserves_direct_and_opposite_sides(scanner):
    scanner.rest.page["markets"] = [listing()]
    assert await scanner.run_scan_once() == 1
    book = scanner.books[TICKER]
    snap = book.get_snapshot()
    assert snap.is_stale and not snap.yes_bids and not snap.no_bids

    scanner.rest.page["markets"] = [listing(yes_bid_size_fp="3.20", yes_ask_dollars="0.45", yes_ask_size_fp="7")]
    assert await scanner.run_scan_once() == 0
    snap = book.get_snapshot()
    assert not snap.is_stale
    assert (snap.best_yes_bid, snap.no_asks[0].qty) == (Decimal("0.40"), Decimal("3.20"))
    assert (snap.best_yes_ask, snap.yes_asks[0].qty) == (Decimal("0.45"), Decimal("7"))

    scanner.rest.page["markets"] = [listing(no_ask_dollars="0.60", no_ask_size_fp="2", no_bid_size_fp="NaN")]
    await scanner.run_scan_once()
    assert book.get_snapshot().no_asks[0].qty == 2
    assert not book.get_snapshot().yes_asks
    book.apply_snapshot([["0.4", 8], ["0.39", 5]], [["0.54", 12]], transport="rest_poll")
    await scanner.run_scan_once()
    assert len(book.get_snapshot().yes_bids) == 2
    assert book.get_snapshot().yes_asks[0].qty == 12


async def test_full_listing_and_close_release_capacity_but_partial_scans_do_not(scanner):
    scanner.rest.page["markets"] = [listing(yes_bid_size_fp="1")]
    await scanner.run_scan_once()
    old = scanner.books[TICKER]
    next_market = listing("KXBTC-TEST-B")
    scanner.rest.page = {"markets": [next_market], "cursor": "more"}
    assert await scanner.run_scan_once() == 0
    assert scanner.books[TICKER] is old
    scanner.rest.page["cursor"] = ""
    assert await scanner.run_scan_once() == 1
    assert old.get_snapshot().is_stale
    assert scanner.known_tickers == {"KXBTC-TEST-B"}
    async with scanner.db.session() as session:
        assert (await session.get(MarketRecord, TICKER)).status == "inactive"

    scanner.rest.page["markets"] = [listing(status="closed"), listing("KXBTC-TEST-X", close_time="2021-01-01T00:00:00Z"),
                                     listing("KXBTC-TEST-C"), next_market | {"result": "yes"}]
    assert await scanner.run_scan_once() == 1
    assert scanner.known_tickers == {"KXBTC-TEST-C"}


async def test_timeout_cannot_extend_expired_book_or_accept_a_late_response(scanner, monkeypatch):
    now = datetime.now(UTC)
    clock = SimpleNamespace(now=lambda tz: now, fromisoformat=datetime.fromisoformat)
    monkeypatch.setattr(discovery, "datetime", clock)
    scanner.rest.page["markets"] = [listing(close_time=(now + timedelta(minutes=1)).isoformat(), yes_bid_size_fp="2")]
    await scanner.run_scan_once()
    old = scanner.books[TICKER]
    scanner.rest.page = None

    async def delayed(*args, **kwargs):
        nonlocal now
        now += timedelta(minutes=1)
        await scanner.run_scan_once()
        return {"orderbook_fp": {"yes_dollars": [["0.46", "7"]]}}

    scanner.rest.get_market_orderbook.side_effect = delayed
    await poller(scanner).refresh_single_book(TICKER)
    assert not scanner.books and not scanner.known_tickers
    assert old.get_snapshot().is_stale and not old.get_snapshot().yes_bids


async def test_poll_prefers_fixed_point_and_invalidates_timeout_and_delisting(scanner):
    book = scanner.books[TICKER] = MarketOrderBook(TICKER)
    rest = scanner.rest.get_market_orderbook
    rest.return_value = {"orderbook": {"yes": [[41, 10]]}, "orderbook_fp": {
        "yes_dollars": [["0.42", "2"]], "no_dollars": [["0.53", "6.25"]]}}
    agent = poller(scanner)
    await agent.refresh_single_book(TICKER)
    snap = book.get_snapshot()
    assert snap.best_yes_bid == Decimal("0.42")
    assert (snap.best_yes_ask, snap.yes_asks[0].qty) == (Decimal("0.47"), Decimal("6.25"))
    rest.side_effect = TimeoutError()
    await agent.refresh_single_book(TICKER)
    assert book.get_snapshot().is_stale and not book.get_snapshot().yes_bids
    rest.side_effect = None
    rest.return_value = {"orderbook": {"yes": [[41, 10]], "no": [[50, 11]]}}
    await agent.refresh_single_book(TICKER)
    assert book.get_snapshot().best_yes_bid == Decimal("0.41")
    rest.side_effect = httpx.HTTPStatusError("gone", request=httpx.Request("GET", "https://test.invalid"),
                                             response=httpx.Response(404))
    await agent.refresh_single_book(TICKER)
    assert not scanner.books and book.get_snapshot().is_stale


async def test_poll_visits_every_book_once_per_pass_despite_removal(scanner, monkeypatch):
    agent = poller(scanner)
    agent.books.update({str(i): MarketOrderBook(str(i)) for i in range(83)})
    agent.refresh_single_book = AsyncMock()
    agent._running = True
    batches = []

    async def sleep(seconds):
        if seconds == 15:
            batches.append(agent.refresh_single_book.await_count)
            if len(batches) == 1:
                del agent.books["47"]
            if len(batches) == 3:
                agent._running = False

    monkeypatch.setattr(monitor, "asyncio", SimpleNamespace(sleep=sleep))
    await agent._poll_loop()
    assert batches == [40, 80, 82]
    assert [call.args[0] for call in agent.refresh_single_book.await_args_list] == list(agent.books)


async def test_invalid_poll_withholds_depth_and_rest_cannot_overwrite_live_book(scanner):
    book = scanner.books[TICKER] = MarketOrderBook(TICKER)
    agent = poller(scanner)
    rest = scanner.rest.get_market_orderbook
    for malformed in (["0.40", "NaN"], ["0.55", 2], ["0.41", None], "24"):
        book.apply_snapshot([["0.41", 3]], [["0.55", 5]])
        rest.return_value = {"orderbook_fp": {"yes_dollars": [malformed], "no_dollars": [["0.55", "5"]]}}
        await agent.refresh_single_book(TICKER)
        assert book.get_snapshot().is_stale and not book.get_snapshot().yes_bids

    rest.return_value = {"orderbook_fp": {"yes_dollars": [["0.42", 1]], "no_dollars": [["0.55", 5]]}}
    book.apply_snapshot([["0.41", 3]], [["0.55", 5]], seq=42, transport="ws")
    await agent.refresh_single_book(TICKER)
    assert book.last_seq == 42
    assert book.get_snapshot().best_yes_bid == Decimal("0.41")
