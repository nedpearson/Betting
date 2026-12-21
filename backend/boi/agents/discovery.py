"""Agent 1 — Market Discovery.

Continuously scans Kalshi for active and newly listed markets.
Extracts title, event details, price ranges, tick sizes, fee models, and settlement criteria.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime

from sqlalchemy import update

from ..config import Settings, get_settings
from ..db import Database, MarketRecord
from ..events import MARKET_DISCOVERED, Event, EventBus
from ..kalshi.client import KalshiRestClient
from ..money import ONE, D, PriceGrid, complement, q_price, q_qty
from ..orderbook import MarketOrderBook
from .base import BaseAgent

log = logging.getLogger("boi.agents.discovery")


def _bid(market: dict, side: str) -> list[list]:
    """A resting bid and the opposite ask are the same level, with the same size."""
    opposite = "no" if side == "yes" else "yes"
    for field in (f"{side}_bid", f"{opposite}_ask"):
        try:
            price = D(market.get(field + "_dollars"))
            size = D(market.get(field + "_size_fp"))
            if (price.is_finite() and size.is_finite() and 0 < price < ONE and size > 0
                    and q_price(price) == price and q_qty(size) == size):
                return [[complement(price) if field.endswith("_ask") else price, size]]
        except (ValueError, ArithmeticError):
            continue
    return []


def _close(market: dict) -> datetime | None:
    if market.get("status") not in ("open", "active") or market.get("result") or market.get("settlement_ts"):
        return None
    try:
        close = datetime.fromisoformat(market.get("close_time"))
    except (ValueError, TypeError):
        return None
    return close if close.tzinfo is not None and close > datetime.now(UTC) else None


class MarketDiscoveryAgent(BaseAgent):
    def __init__(
        self,
        bus: EventBus,
        rest_client: KalshiRestClient,
        db: Database,
        books: dict[str, MarketOrderBook],
        settings: Settings | None = None,
    ):
        super().__init__(name="Agent-01-MarketDiscovery", role="Market Discovery Specialist", bus=bus)
        self.rest = rest_client
        self.db = db
        self.books = books
        self.settings = settings or get_settings()
        self._closes: dict[str, datetime] = {}
        self.known_tickers = self._closes.keys()
        self._retired: set[str] = set()
        self._timer: asyncio.TimerHandle | None = None
        self._running = False
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        if self._task is None:
            self._running = True
            self._task = asyncio.create_task(self._scan_loop(), name="market-discovery")

    async def stop(self) -> None:
        self._running = False
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

        if self._timer:
            self._timer.cancel()
            self._timer = None

    def _retire(self, ticker: str) -> None:
        self._closes.pop(ticker, None)
        self._retired.add(ticker)
        book = self.books.pop(ticker, None)
        if book:
            book.reset()
            book.gap_detected = True

    def _expire(self) -> None:
        # Expire at the exchange close even while discovery is blocked on network I/O.
        if self._timer:
            self._timer.cancel()
            self._timer = None
        now = datetime.now(UTC)
        for ticker, close in list(self._closes.items()):
            if close <= now or ticker not in self.books:
                self._retire(ticker)
        if self._closes:
            delay = (min(self._closes.values()) - now).total_seconds()
            self._timer = asyncio.get_running_loop().call_later(delay, self._expire)

    async def run_scan_once(self) -> int:
        self.mark_active()
        self._expire()
        discovered = 0
        try:
            # 1. Fetch targeted high-volume liquid series
            target_series = [
                "KXHIGHAUS", "KXHIGHLAX", "KXHIGHNY", "KXHIGHDEN", "KXHIGHCHI", "KXHIGHMIA",
                "KXBTC", "KXETH", "KXNHLGAME", "KXNBASPREAD", "KXNBA"
            ]
            raw_markets: list[dict] = []
            complete: set[str] = set()
            for s in target_series:
                try:
                    resp = await self.rest.get_markets(status="open", series_ticker=s, limit=50)
                    rows = resp["markets"]
                    if not isinstance(rows, list):
                        continue
                    raw_markets.extend(rows)
                    if resp.get("cursor") == "" and all(
                        isinstance(m, dict) and str(m.get("ticker")).startswith(s + "-") for m in rows
                    ):
                        complete.add(s)
                except Exception as exc:
                    log.debug("Discovery unavailable for %s: %s", s, type(exc).__name__)

            # 2. Also fetch broader open markets (excluding multivariate MVE)
            try:
                resp = await self.rest.get_markets(status="open", limit=300, mve_filter="exclude")
                raw_markets.extend(resp.get("markets", []))
            except Exception:
                pass

            log.info("MarketDiscovery gathered %d candidate market objects", len(raw_markets))

            # Only an exhaustive series response can establish absence. A timeout or
            # a truncated page must not evict open markets beyond its first page.
            candidates = {m["ticker"]: m for m in raw_markets
                          if isinstance(m, dict) and isinstance(m.get("ticker"), str) and m["ticker"]}
            self._expire()
            for ticker in list(self.known_tickers):
                if ticker not in candidates and ticker.partition("-")[0] in complete:
                    self._retire(ticker)
                elif ticker in candidates and _close(candidates[ticker]) is None:
                    self._retire(ticker)

            records_to_save: list[MarketRecord] = []
            for ticker, m in candidates.items():
                close_time = _close(m)
                if close_time is None:
                    continue
                event_ticker = m.get("event_ticker") or ""
                series_ticker = event_ticker.partition("-")[0]

                is_new = ticker not in self.known_tickers
                if is_new and len(self.known_tickers) >= self.settings.max_tracked_markets:
                    continue
                book = self.books.get(ticker)
                if not book:
                    grid = PriceGrid.from_api(m.get("price_ranges"))
                    book = MarketOrderBook(ticker=ticker, grid=grid)
                    self.books[ticker] = book
                self._closes[ticker] = close_time
                self._retired.discard(ticker)

                # A discovery row cannot replace a fresh depth snapshot or reset a WS sequence.
                if book.transport != "ws" and (book.transport in ("init", "discovery")
                        or book.get_snapshot(self.settings.max_rest_book_age_sec).is_stale):
                    yes_bids, no_bids = _bid(m, "yes"), _bid(m, "no")
                    if yes_bids or no_bids:
                        book.apply_snapshot(yes_bids, no_bids, transport="discovery")
                    else:
                        book.reset()
                        book.gap_detected = True

                rec = MarketRecord(
                    ticker=ticker,
                    event_ticker=event_ticker,
                    series_ticker=series_ticker,
                    category=m.get("category"),
                    title=m.get("title", ""),
                    yes_sub_title=m.get("yes_sub_title"),
                    status=m.get("status", "open"),
                    close_time=close_time,
                    result=m.get("result"),
                    raw=m,
                    updated_at=datetime.now(UTC),
                )
                records_to_save.append(rec)

                if is_new:
                    discovered += 1
                    await self.bus.publish(
                        Event(
                            type=MARKET_DISCOVERED,
                            source=self.name,
                            ticker=ticker,
                            payload={
                                "ticker": ticker,
                                "event_ticker": event_ticker,
                                "series_ticker": series_ticker,
                                "title": rec.title,
                                "yes_sub_title": rec.yes_sub_title,
                                "close_time": close_time.isoformat() if close_time else None,
                                "strike_type": m.get("strike_type"),
                                "floor_strike": m.get("floor_strike"),
                                "cap_strike": m.get("cap_strike"),
                            },
                        )
                    )

            self._expire()
            retired = self._retired.copy()
            if records_to_save or retired:
                async with self.db.session() as session:
                    for r in records_to_save:
                        await session.merge(r)
                    if retired:
                        await session.execute(update(MarketRecord).where(
                            MarketRecord.ticker.in_(retired), MarketRecord.status.in_(("active", "open"))
                        ).values(status="inactive"))
                    await session.commit()
                self._retired.difference_update(retired)

            self.record_decision(
                f"Scanned {len(raw_markets)} markets; tracking {len(self.known_tickers)} (new: {discovered})"
            )
            return discovered
        except Exception as e:
            self.record_error(f"Market discovery scan error: {e}")
            return 0
        finally:
            self._expire()

    async def _scan_loop(self) -> None:
        while self._running:
            await self.run_scan_once()
            await asyncio.sleep(self.settings.discovery_interval_sec)
