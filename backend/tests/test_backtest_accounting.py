"""Point-in-time paper accounting with joined market settlement fields."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from boi.backtest import BacktestSimulator

START = datetime(2026, 1, 1, tzinfo=UTC)


def signal(ticker="KXTEST-A", minute=0, **changes):
    ts = START + timedelta(minutes=minute)
    return {
        "ticker": ticker,
        "ts": ts,
        "side": "yes",
        "forecast_prob": 0.8,
        "market_prob": 0.6,
        "executable_price": "0.50",
        "close_time": ts + timedelta(minutes=15),
        "settlement_ts": ts + timedelta(minutes=16),
        "status": "finalized",
        "result": "yes",
        **changes,
    }


def test_only_previously_settled_profits_increase_sizing():
    rows = [
        signal("A", executable_price="0.10"),
        signal("B", 1),
        signal("C", 16),
        signal("D", 17),
    ]
    report = BacktestSimulator(Decimal("100")).run_simulation("test", rows[::-1])
    assert {r["ticker"]: int(r["contracts"]) for r in report.trades} == {"A": 9, "B": 1, "C": 1, "D": 2}
    assert Decimal(report.trades[0]["cost_basis"]) == Decimal("0.96")
    assert report.ending_cash == 100 + report.total_pnl
    assert report.profit_factor is None
    assert report.bootstrap_pnl_ci_95 is None


def test_pending_exposure_never_exceeds_cash_and_releases_after_settlement():
    entries = [signal(f"KXTEST-{i}", executable_price="0.98") for i in range(120)]
    sim = BacktestSimulator(Decimal("100"))
    pending = sim.run_simulation("pending", entries, as_of=START + timedelta(minutes=15))
    assert pending.pending_cost == Decimal("99.99")
    assert pending.ending_cash == Decimal("0.01")
    assert pending.pending_trades == 101 and pending.skipped_signals == 19
    assert pending.total_trades == 0 and pending.total_pnl == 0
    assert pending.win_rate is pending.brier_score is pending.log_loss_score is pending.ece is None
    final = sim.run_simulation("settled", [*entries, signal("LATER", 18)])
    assert final.pending_cost == 0 and final.total_trades == 102
    assert final.skipped_signals == 19
    assert final.ending_cash == Decimal("100") + final.total_pnl


def test_only_finalized_binary_labels_with_valid_settlement_times_are_scored():
    changes = [
        {"result": None},
        {"result": "void"},
        {"status": "determined"},
        {"status": None},
        {"settlement_ts": None},
        {"settlement_ts": START},
        {"settlement_ts": START + timedelta(hours=1)},
        {"settlement_ts": "2026-01-01T00:30:00"},
    ]
    unresolved = [signal(str(i), **patch) for i, patch in enumerate(changes)]
    report = BacktestSimulator().run_simulation(
        "labels",
        [*unresolved, signal(side="NO", result="no", settlement_ts="2026-01-01T00:25:00Z")],
        as_of=START + timedelta(minutes=30),
    )
    assert report.pending_trades == len(changes)
    assert report.total_trades == report.winning_trades == 1
    assert report.total_fees == Decimal("0.16")
    assert report.brier_score == pytest.approx(0.8**2)  # Inputs are YES probabilities even on a NO fill.
    assert report.market_brier_score == pytest.approx(0.6**2)
    assert report.ending_cash + report.pending_cost == 500 + report.total_pnl


def test_fee_inclusive_whole_contracts_respect_both_sides_of_observed_book():
    rows = [
        signal("A", yes_bid_qty="20.00", yes_ask_qty="1.90"),
        signal("B", side="no", yes_bid_qty="3.25", yes_ask_qty="20.00"),
        signal("C", executable_price="0.0001"),
        signal("D", yes_ask_qty=None),
        signal("E", side="no", yes_bid_qty="0.99"),
        signal("F", side="no", yes_ask_qty="100"),
    ]
    report = BacktestSimulator().run_simulation("depth", rows)
    assert [t["contracts"] for t in report.trades[:2]] == ["1", "3"]
    assert report.skipped_signals == 3
    assert all(Decimal(t["cost_basis"]) <= Decimal("5") for t in report.trades)
    assert Decimal(report.trades[2]["cost_basis"]) > Decimal("4.98")


def test_drawdown_groups_equal_settlements_and_uses_peak_at_loss():
    rows = [signal("A", result="no"), signal("B"), signal("C", 17, executable_price="0.10")]
    sim = BacktestSimulator()
    report = sim.run_simulation("equity", rows)
    assert report.max_drawdown_dollars == Decimal("0.32")
    assert report.max_drawdown_pct == pytest.approx(0.32 / 500)
    assert sim.run_simulation("equity", rows[::-1]).max_drawdown_dollars == report.max_drawdown_dollars


def test_invalid_signals_cannot_create_or_grade_fills():
    changes = [
        {"forecast_prob": float("nan")},
        {"market_prob": 1.1},
        {"side": "watch"},
        {"executable_price": "0.51001"},
        {"executable_price": "NaN"},
        {"ts": START.replace(tzinfo=None)},
        {"close_time": START},
        {"close_time": None},
    ]
    report = BacktestSimulator().run_simulation(
        "invalid", [signal(str(i), **v) for i, v in enumerate(changes)]
    )
    assert report.skipped_signals == len(changes)
    assert report.pending_cost == report.total_pnl == 0
    with pytest.raises(ValueError, match="Duplicate"):
        BacktestSimulator().run_simulation("duplicate", [signal(), signal()])
    with pytest.raises(ValueError, match="Conflicting"):
        BacktestSimulator().run_simulation("conflict", [signal(), signal(minute=1, result="no")])
    with pytest.raises(ValueError, match="bankroll"):
        BacktestSimulator(Decimal(0))
