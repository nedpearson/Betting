"""Agent 2 — Live Market Monitor.

Monitors order book depth, executable bids/asks, spreads, and market latency.
Emits batched UI ticks and flags stale feeds.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque

import httpx

from ..config import Settings, get_settings
from ..db import Database
from ..events import UI_TICKS, Event, EventBus
from ..kalshi.client import KalshiRestClient
from ..money import ONE, D, q_price, q_qty
from ..orderbook import MarketOrderBook
from .base import BaseAgent

log = logging.getLogger("boi.agents.monitor")


def _levels(book: dict, side: str) -> list[list]:
    # Fixed-point prices are dollars. The old yes/no arrays used integer cents.
    for key in (side + "_dollars", side + "_dollars_fp", side):
        if key not in book:
            continue
        result = []
        for level in book[key] or []:
            if not isinstance(level, (list, tuple)) or len(level) != 2:
                raise ValueError("Invalid order book level")
            price, size = level
            if key == side and type(price) is not int:
                raise ValueError("Legacy prices must be integer cents")
            p = D(price) / 100 if key == side else D(price)
            q = D(size)
            if not (p.is_finite() and q.is_finite() and 0 < p < ONE and q > 0
                    and q_price(p) == p and q_qty(q) == q):
                raise ValueError("Invalid order book level")
            result.append([p, q])
        return result
    return []


class LiveMarketMonitorAgent(BaseAgent):
    def __init__(
        self,
        bus: EventBus,
        rest_client: KalshiRestClient,
        db: Database,
        books: dict[str, MarketOrderBook],
        settings: Settings | None = None,
    ):
        super().__init__(name="Agent-02-LiveMarketMonitor", role="Microstructure & Feed Monitor", bus=bus)
        self.rest = rest_client
        self.db = db
        self.books = books
        self.settings = settings or get_settings()
        self._running = False
        self._poll_task: asyncio.Task | None = None
        self._ui_batch_task: asyncio.Task | None = None

    def start(self) -> None:
        if self._poll_task is None:
            self._running = True
            self._poll_task = asyncio.create_task(self._poll_loop(), name="market-monitor-poll")
            self._ui_batch_task = asyncio.create_task(self._ui_tick_loop(), name="market-monitor-ui")

    async def stop(self) -> None:
        self._running = False
        for t in (self._poll_task, self._ui_batch_task):
            if t:
                t.cancel()
                try:
                    await t
                except asyncio.CancelledError:
                    pass
        self._poll_task = None
        self._ui_batch_task = None

    async def refresh_single_book(self, ticker: str) -> None:
        """Poll orderbook via REST for single market."""
        book = self.books.get(ticker)
        if not book:
            return
        previous = book.last_updated_mono
        started = time.monotonic()
        try:
            raw = await self.rest.get_market_orderbook(ticker, depth=30)
            if self.books.get(ticker) is not book or book.last_updated_mono != previous:
                return  # Superseded or delisted while this request was outstanding.
            if time.monotonic() - started >= self.settings.max_rest_book_age_sec:
                raise TimeoutError("Stale order book response")
            if book.transport == "ws" and not book.get_snapshot(self.settings.max_market_data_age_sec).is_stale:
                return  # Keep the live stream's sequence intact.
            ob = raw.get("orderbook_fp") or raw.get("orderbook")
            yes_raw, no_raw = _levels(ob, "yes"), _levels(ob, "no")
            if not yes_raw and not no_raw:
                raise ValueError("No resting bids")
            if yes_raw and no_raw and max(yes_raw)[0] + max(no_raw)[0] >= ONE:
                raise ValueError("Crossed order book")
            book.apply_snapshot(yes_raw, no_raw, transport="rest_poll")
        except Exception as e:
            if self.books.get(ticker) is book and book.last_updated_mono == previous:
                delisted = isinstance(e, httpx.HTTPStatusError) and e.response.status_code in (404, 410)
                if delisted:
                    self.books.pop(ticker)
                if delisted or book.transport != "ws":
                    book.reset()
                    book.gap_detected = True
            log.debug("REST orderbook refresh failed for %s: %s", ticker, e)

    async def _poll_loop(self) -> None:
        """Periodic REST refresh across tracked markets when WS is unauthenticated or auxiliary."""
        pending: deque[str] = deque()
        while self._running:
            self.mark_active()
            # Finish each pass before revisiting its first ticker. New listings join the next pass.
            if not pending:
                pending.extend(self.books)
            if pending:
                polled = 0
                while self._running and pending and polled < 40:
                    ticker = pending.popleft()
                    if ticker not in self.books:
                        continue
                    await self.refresh_single_book(ticker)
                    polled += 1
                    await asyncio.sleep(0.3)
                self.record_decision(f"Order Book Monitor: Active | Polled {polled} books")
            else:
                self.record_decision("Order Book Monitor: Active | Monitoring order book synchronizer")
            await asyncio.sleep(15.0)

    async def _ui_tick_loop(self) -> None:
        """Broadcast throttled top-of-book updates to UI stream every 1 second."""
        while self._running:
            await asyncio.sleep(1.0)
            if not self.books:
                continue

            ticks = []
            for ticker, book in list(self.books.items()):
                snap = book.get_snapshot(max_age_sec=self.settings.max_rest_book_age_sec)
                if snap.is_stale:
                    continue
                ticks.append({
                    "ticker": ticker,
                    "best_yes_bid": str(snap.best_yes_bid) if snap.best_yes_bid else None,
                    "best_yes_ask": str(snap.best_yes_ask) if snap.best_yes_ask else None,
                    "spread": str(snap.spread) if snap.spread else None,
                    "mid_price": str(snap.mid_price) if snap.mid_price else None,
                    "transport": snap.transport,
                    "updated_utc": snap.last_updated_utc.isoformat(),
                })

            if ticks:
                await self.bus.publish(
                    Event(
                        type=UI_TICKS,
                        source=self.name,
                        payload={"ticks": ticks, "count": len(ticks)},
                    )
                )
                self.record_decision(f"Dispatched {len(ticks)} live book ticks to UI stream")
