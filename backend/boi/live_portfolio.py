"""Read-only account status from fresh Kalshi balance and position responses.

Field semantics: https://docs.kalshi.com/api-reference/portfolio/get-balance
and https://docs.kalshi.com/api-reference/portfolio/get-positions.
"""

from __future__ import annotations

import asyncio
import re
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Any


def _number(value: Any) -> Decimal | None:
    if isinstance(value, bool) or not isinstance(value, (str, int, float, Decimal)):
        return None
    text = str(value).strip()
    if not re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)", text):
        return None
    try:
        result = Decimal(text)
        return result if result.is_finite() else None
    except InvalidOperation:
        return None


def _amount(row: dict, field: str) -> Decimal | None:
    fixed = f"{field}_dollars"
    # A malformed present dollar field must never turn into a legacy zero.
    if fixed in row:
        return _number(row[fixed])
    cents = _number(row.get(field))
    return None if cents is None else cents / 100


def _money(value: Decimal | None) -> str | None:
    return None if value is None else f"{value:.4f}"


def _unavailable(status: str, error: str) -> dict:
    return {
        "status": status, "kalshi_connected": False, "error": error,
        "available_cash": None, "portfolio_value": None, "total_equity": None,
        "positions": [], "open_positions_count": 0,
    }


def _snapshot(balance: Any, position_page: Any) -> dict:
    if not isinstance(balance, dict) or not isinstance(position_page, dict):
        raise ValueError("Invalid account response")
    cash = _amount(balance, "balance")
    value = _amount(balance, "portfolio_value")
    rows = position_page.get("market_positions")
    cursor = position_page.get("cursor")
    if cash is None or value is None or not isinstance(rows, list):
        raise ValueError("Incomplete account response")
    if cursor is not None and not isinstance(cursor, str):
        raise ValueError("Invalid positions cursor")

    positions = []
    costs: list[Decimal | None] = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid position")
        ticker = row.get("ticker")
        signed = _number(row.get("position_fp") if "position_fp" in row else row.get("position"))
        if not isinstance(ticker, str) or not ticker.strip() or signed is None:
            raise ValueError("Incomplete position")
        if signed == 0:
            continue
        count = abs(signed)
        cost = _amount(row, "market_exposure")
        costs.append(cost)
        updated = row.get("last_updated_ts")
        positions.append({
            "ticker": ticker, "side": "no" if signed < 0 else "yes",
            "contracts": str(count), "cost_basis": _money(cost),
            "cost_basis_excludes_fees": True,
            "avg_entry": _money(None if cost is None else cost / count),
            "current_mid": None, "current_value": None, "unrealized_pnl": None,
            "realized_pnl": _money(_amount(row, "realized_pnl")),
            "fees_paid": _money(_amount(row, "fees_paid")),
            "max_payout": _money(count), "potential_profit": None,
            "last_updated": updated if isinstance(updated, str) else None,
        })

    complete = not cursor
    cost_total = sum(costs, Decimal(0)) if complete and all(cost is not None for cost in costs) else None
    source_time = _number(balance.get("updated_ts"))
    return {
        "status": "verified_live", "kalshi_connected": True,
        "verified_at": datetime.now(UTC).isoformat(),
        "source_updated_ts": int(source_time) if source_time is not None and source_time >= 0 and source_time == source_time.to_integral_value() else None,
        "available_cash": _money(cash), "portfolio_value": _money(value),
        "total_equity": _money(cash + value), "total_cost_basis": _money(cost_total),
        "starting_bankroll": None, "total_open_risk": None, "unrealized_pnl": None,
        "realized_pnl": None, "total_fees": None, "drawdown_pct": None,
        "open_positions_count": len(positions), "positions": positions,
        "positions_complete": complete,
        # Orders/fills were not fetched: omit them so the UI shows unavailable,
        # rather than claiming that an empty account history was verified.
    }


async def read_live_portfolio(rest: Any) -> dict:
    if rest is None or getattr(rest, "signer", None) is None:
        return _unavailable("unauthenticated", "No authenticated Kalshi connection is configured.")
    try:
        balance, positions = await asyncio.gather(rest.get_balance(), rest.get_positions())
        return _snapshot(balance, positions)
    except Exception:
        # Never return old DB/paper positions, partial cash, or exception text
        # (which may contain upstream request details) as a verified account.
        return _unavailable("unavailable", "Kalshi account could not be verified. Refresh to try again.")
