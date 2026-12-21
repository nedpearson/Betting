"""Offline replay at supplied executable prices, with standard taker fees.

Inputs must be point-in-time forecasts and quotes. This simulator cannot establish
their provenance, execution latency or whether a hypothetical fill occurred.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from itertools import groupby
from typing import Any

from .fees import default_fee_fn
from .money import ONE, ZERO, D, q_price
from .stats import bootstrap_mean_ci, brier, expected_calibration_error, log_loss


@dataclass
class BacktestTrade:
    ticker: str
    entry_ts: datetime
    side: str  # "yes" | "no"
    contracts: Decimal
    entry_price: Decimal
    fees: Decimal
    cost_basis: Decimal
    strategy: str
    model_prob: float
    market_prob: float
    settlement_ts: datetime | None = None
    settlement_result: str | None = None
    pnl: Decimal = ZERO
    roi: Decimal = ZERO


@dataclass
class BacktestReport:
    strategy_name: str
    total_trades: int  # Finalized fills only. Pending costs remain reserved separately.
    winning_trades: int
    losing_trades: int
    win_rate: float | None
    total_pnl: Decimal
    total_fees: Decimal
    net_roi: float
    profit_factor: float | None
    max_drawdown_dollars: Decimal
    max_drawdown_pct: float
    brier_score: float | None
    log_loss_score: float | None
    ece: float | None
    bootstrap_pnl_ci_95: tuple[float, float] | None
    trades: list[dict[str, Any]]
    pending_trades: int
    pending_cost: Decimal
    ending_cash: Decimal
    skipped_signals: int
    market_brier_score: float | None
    market_log_loss_score: float | None


def _timestamp(value: Any) -> datetime | None:
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, datetime) or value.utcoffset() is None:
        return None
    return value.astimezone(UTC)


def _contracts(price: Decimal, budget: Decimal, quantity: Decimal | None) -> Decimal:
    """Largest whole-contract fill fitting both depth and the fee-inclusive cash cap."""
    low, high = 0, int(budget // price)
    if quantity is not None:
        high = int(min(quantity, high))
    while low < high:
        mid = (low + high + 1) // 2
        cost = mid * price + default_fee_fn(price, D(mid), is_taker=True)
        if cost <= budget:
            low = mid
        else:
            high = mid - 1
    return D(low)


class BacktestSimulator:
    def __init__(self, initial_bankroll: Decimal = Decimal("500")):
        self.initial_bankroll = D(initial_bankroll)
        if not self.initial_bankroll.is_finite() or self.initial_bankroll <= ZERO:
            raise ValueError("Expected a positive finite bankroll")

    def run_simulation(
        self, strategy_name: str, historical_signals: list[dict], *, as_of: datetime | None = None
    ) -> BacktestReport:
        """Replay one strategy. forecast_prob and market_prob both refer to YES.

        Supply ticker, decision ts, close_time, side, executable_price and both probabilities.
        If MarketTick depth is supplied, cap buys by yes_ask_qty (YES) or yes_bid_qty (NO).
        Join finalized market status, result and settlement_ts by ticker. Missing or invalid
        labels keep capital reserved. All timestamps require an explicit UTC offset.
        """
        now = datetime.now(UTC)
        cutoff = now if as_of is None else _timestamp(as_of)
        if cutoff is None or cutoff > now:
            raise ValueError("Expected a timezone-aware historical cutoff")

        # Entries precede settlements at the same instant, so sizing uses only
        # strictly earlier results. The event index pairs each fill with its own label.
        events: list[tuple[datetime, bool, int]] = []
        seen = set()
        labels: dict[str, tuple[datetime, datetime, str]] = {}
        for i, sig in enumerate(historical_signals):
            ts, close = _timestamp(sig.get("ts")), _timestamp(sig.get("close_time"))
            ticker = sig.get("ticker")
            if (
                not ts
                or not close
                or ts >= close
                or ts > cutoff
                or not isinstance(ticker, str)
                or not ticker.strip()
            ):
                continue
            if (ticker, ts) in seen:
                raise ValueError("Duplicate ticker and decision time")
            seen.add((ticker, ts))
            events.append((ts, False, i))
            settled = _timestamp(sig.get("settlement_ts"))
            if (
                sig.get("status") == "finalized"
                and sig.get("result") in ("yes", "no")
                and settled
                and close <= settled <= cutoff
            ):
                label = (close, settled, sig["result"])
                if labels.setdefault(ticker, label) != label:
                    raise ValueError("Conflicting final results for one ticker")
                events.append((settled, True, i))

        trades: list[BacktestTrade] = []
        pending: dict[int, BacktestTrade] = {}
        equity = peak = self.initial_bankroll
        reserved = max_drawdown = max_dd_pct = ZERO
        for at, batch in groupby(sorted(events), key=lambda e: e[0]):
            for _, settle, i in batch:
                sig = historical_signals[i]
                if settle:
                    trade = pending.pop(i, None)
                    if trade is None:
                        continue
                    reserved -= trade.cost_basis
                    trade.settlement_ts = at
                    trade.settlement_result = sig["result"]
                    payout = trade.contracts if trade.side == trade.settlement_result else ZERO
                    trade.pnl = payout - trade.cost_basis
                    trade.roi = trade.pnl / trade.cost_basis
                    equity += trade.pnl
                    trades.append(trade)
                    continue

                side = str(sig.get("side")).lower()
                if side not in ("yes", "no"):
                    continue
                depth_key = "yes_ask_qty" if side == "yes" else "yes_bid_qty"
                try:
                    p_model, p_market = float(sig["forecast_prob"]), float(sig["market_prob"])
                    price = D(sig["executable_price"])
                    has_depth = "yes_bid_qty" in sig or "yes_ask_qty" in sig
                    qty = D(sig[depth_key]) if has_depth else None
                except (KeyError, TypeError, ValueError, OverflowError):
                    continue
                if not (
                    0 <= p_model <= 1
                    and 0 <= p_market <= 1
                    and price.is_finite()
                    and ZERO < price < ONE
                    and price == q_price(price)
                ):
                    continue
                if qty is not None and (not qty.is_finite() or qty < ONE):
                    continue
                risk_cap = equity * Decimal("0.01")
                if risk_cap < ONE:
                    continue
                contracts = _contracts(price, min(risk_cap, equity - reserved), qty)
                if not contracts:
                    continue
                fee = default_fee_fn(price, contracts, is_taker=True)
                cost = contracts * price + fee
                reserved += cost
                pending[i] = BacktestTrade(
                    ticker=sig["ticker"],
                    entry_ts=at,
                    side=side,
                    contracts=contracts,
                    entry_price=price,
                    fees=fee,
                    cost_basis=cost,
                    strategy=strategy_name,
                    model_prob=p_model,
                    market_prob=p_market,
                )

            # Report realized drawdown. Simultaneous resolutions form a single equity move.
            peak = max(peak, equity)
            max_drawdown = max(max_drawdown, peak - equity)
            max_dd_pct = max(max_dd_pct, (peak - equity) / peak)

        n = len(trades)
        wins = sum(t.side == t.settlement_result for t in trades)
        gross_profit = sum((t.pnl for t in trades if t.pnl > ZERO), ZERO)
        gross_loss = sum((-t.pnl for t in trades if t.pnl < ZERO), ZERO)
        probs = [t.model_prob for t in trades]
        market = [t.market_prob for t in trades]
        outcomes = [int(t.settlement_result == "yes") for t in trades]
        return BacktestReport(
            strategy_name=strategy_name,
            total_trades=n,
            winning_trades=wins,
            losing_trades=n - wins,
            win_rate=wins / n if n else None,
            total_pnl=equity - self.initial_bankroll,
            total_fees=sum((t.fees for t in trades), ZERO),
            net_roi=float((equity - self.initial_bankroll) / self.initial_bankroll),
            profit_factor=float(gross_profit / gross_loss) if gross_loss else None,
            max_drawdown_dollars=max_drawdown,
            max_drawdown_pct=float(max_dd_pct),
            brier_score=brier(probs, outcomes) if n else None,
            log_loss_score=log_loss(probs, outcomes) if n else None,
            ece=expected_calibration_error(probs, outcomes) if n else None,
            bootstrap_pnl_ci_95=bootstrap_mean_ci([float(t.pnl) for t in trades]) if n >= 10 else None,
            pending_trades=len(pending),
            pending_cost=reserved,
            ending_cash=equity - reserved,
            skipped_signals=len(historical_signals) - n - len(pending),
            market_brier_score=brier(market, outcomes) if n else None,
            market_log_loss_score=log_loss(market, outcomes) if n else None,
            trades=[
                {
                    "ticker": t.ticker,
                    "entry_ts": t.entry_ts.isoformat(),
                    "settlement_ts": t.settlement_ts.isoformat() if t.settlement_ts else None,
                    "side": t.side,
                    "contracts": str(t.contracts),
                    "entry_price": str(t.entry_price),
                    "fees": str(t.fees),
                    "cost_basis": str(t.cost_basis),
                    "pnl": str(t.pnl),
                    "roi": str(t.roi),
                    "won": t.side == t.settlement_result,
                }
                for t in trades
            ],
        )
