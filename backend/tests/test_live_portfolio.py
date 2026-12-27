"""Fresh portfolio contract; every exchange method is mocked and no keys are loaded."""

import copy
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from boi.live_portfolio import read_live_portfolio


def rest_fixture():
    return SimpleNamespace(
        signer=object(),
        get_orders=AsyncMock(return_value={"orders": []}),
        get_balance=AsyncMock(return_value={
            "balance": 11781, "balance_dollars": "117.8123",
            "portfolio_value": 234, "portfolio_value_dollars": "2.3456", "updated_ts": 1797274500,
        }),
        get_positions=AsyncMock(return_value={"market_positions": [{
            "ticker": "FIXTURE-NO", "position_fp": "-2.50", "market_exposure_dollars": "0.7500",
            "realized_pnl_dollars": "0.1000", "fees_paid_dollars": "0.0200",
        }]}),
    )


class LivePortfolioTests(unittest.IsolatedAsyncioTestCase):
    async def test_fresh_account_has_verified_contract_and_truthful_money(self):
        rest = rest_fixture()
        result = await read_live_portfolio(rest)
        self.assertEqual(result["status"], "verified_live")
        self.assertTrue(result["kalshi_connected"])
        self.assertEqual(result["available_cash"], "117.8123")
        self.assertEqual(result["portfolio_value"], "2.3456")
        self.assertEqual(result["total_equity"], "120.1579")
        self.assertIsNotNone(datetime.fromisoformat(result["verified_at"]).tzinfo)
        self.assertEqual(result["source_updated_ts"], 1797274500)
        position = result["positions"][0]
        self.assertEqual((position["side"], position["contracts"], position["avg_entry"]), ("no", "2.50", "0.3000"))
        self.assertEqual(position["max_payout"], "2.5000")
        self.assertIsNone(position["unrealized_pnl"])
        for key in ["starting_bankroll", "total_open_risk", "unrealized_pnl", "realized_pnl", "total_fees", "drawdown_pct"]:
            self.assertIsNone(result[key], key)
        self.assertNotIn("orders", result)
        self.assertNotIn("recent_fills", result)
        rest.get_balance.assert_awaited_once_with()
        rest.get_positions.assert_awaited_once_with()

    async def test_complete_resting_orders_only_expose_affected_tickers(self):
        rest = rest_fixture()
        row = {"ticker": "FIXTURE-NO", "order_id": "private", "status": "resting"}
        rest.get_orders.side_effect = [{"orders": [], "cursor": "next"}, {"orders": [row, row]}]
        result = await read_live_portfolio(rest)
        self.assertTrue(result["resting_orders_complete"])
        self.assertEqual(result["resting_orders"], [{"ticker": "FIXTURE-NO", "status": "resting"}])
        rest.get_orders.assert_awaited_with(status="resting", cursor="next")

    async def test_missing_resting_orders_block_quotes_without_clearing_positions(self):
        for page in [{"orders": [{}]}, {"orders": [], "cursor": "repeat"}, {"error": "fixture", "orders": []}, None]:
            rest = rest_fixture()
            if page is None:
                rest.get_orders.side_effect = TimeoutError()
            else:
                rest.get_orders.return_value = page
            result = await read_live_portfolio(rest)
            self.assertFalse(result["resting_orders_complete"])
            self.assertNotIn("resting_orders", result)
            self.assertEqual(result["open_positions_count"], 1)

    async def test_zero_balance_and_empty_positions_replace_previous_live_holdings(self):
        rest = rest_fixture()
        self.assertEqual(len((await read_live_portfolio(rest))["positions"]), 1)
        rest.get_balance.return_value = {"balance": 0, "portfolio_value": 0}
        rest.get_positions.return_value = {"market_positions": []}
        result = await read_live_portfolio(rest)
        self.assertEqual(result["status"], "verified_live")
        self.assertEqual(result["available_cash"], "0.0000")
        self.assertEqual(result["total_equity"], "0.0000")
        self.assertEqual(result["positions"], [])
        self.assertEqual(result["total_cost_basis"], "0.0000")

    async def test_failed_or_partial_read_after_success_cannot_reuse_cash_or_positions(self):
        for method in ["get_balance", "get_positions"]:
            for failure in [PermissionError("fixture auth failure"), RuntimeError("fixture 429"), TimeoutError("fixture timeout")]:
                rest = rest_fixture()
                self.assertEqual((await read_live_portfolio(rest))["status"], "verified_live")
                getattr(rest, method).side_effect = failure
                result = await read_live_portfolio(rest)
                self.assertEqual(result["status"], "unavailable")
                self.assertFalse(result["kalshi_connected"])
                self.assertIsNone(result["available_cash"])
                self.assertIsNone(result["total_equity"])
                self.assertEqual(result["positions"], [])
                self.assertNotIn("verified_at", result)
                self.assertNotIn("fixture", result["error"])

    async def test_malformed_required_data_never_verifies_or_defaults_to_zero(self):
        cases = [
            ("get_balance", {}), ("get_balance", {"balance": 0}),
            ("get_balance", {"balance": 0, "portfolio_value": 0, "balance_dollars": ""}),
            ("get_balance", {"balance": 0, "portfolio_value": 0, "balance_dollars": None}),
            ("get_balance", {"balance_dollars": "NaN", "portfolio_value": 0}),
            ("get_balance", {"balance": False, "portfolio_value": 0}),
            ("get_positions", {}), ("get_positions", {"market_positions": None}),
            ("get_positions", {"market_positions": [None]}),
            ("get_positions", {"market_positions": [{"ticker": "FIXTURE", "position_fp": ""}]}),
            ("get_positions", {"market_positions": [{"position_fp": "1.00"}]}),
        ]
        for method, value in cases:
            rest = rest_fixture()
            getattr(rest, method).return_value = value
            result = await read_live_portfolio(rest)
            self.assertEqual(result["status"], "unavailable", (method, value))
            self.assertFalse(result["kalshi_connected"])
            self.assertNotIn("verified_at", result)

    async def test_missing_signer_never_uses_a_simulated_account_or_calls_exchange(self):
        rest = rest_fixture()
        rest.signer = None
        result = await read_live_portfolio(rest)
        self.assertEqual(result["status"], "unauthenticated")
        self.assertIsNone(result["available_cash"])
        rest.get_balance.assert_not_awaited()
        rest.get_positions.assert_not_awaited()

    async def test_partial_positions_never_claim_complete_cost_totals(self):
        rest = rest_fixture()
        rest.get_positions.return_value = copy.deepcopy(rest.get_positions.return_value)
        rest.get_positions.return_value["cursor"] = "fixture-next-page"
        result = await read_live_portfolio(rest)
        self.assertEqual(result["status"], "verified_live")
        self.assertFalse(result["positions_complete"])
        self.assertIsNone(result["total_cost_basis"])


class PortfolioRouteTests(unittest.TestCase):
    def test_http_producer_replaces_legacy_tracker_and_propagates_fresh_failure(self):
        from fastapi.testclient import TestClient
        from boi.api import create_app

        rest = rest_fixture()
        db = MagicMock()
        system = SimpleNamespace(rest=rest, books={})
        stale = {"kalshi_connected": True, "available_cash": "999.00", "positions": [{"ticker": "STALE-DB"}]}
        # This reproduces the previous route's stale DB summary without a database.
        with patch("boi.portfolio.PortfolioTracker") as tracker:
            tracker.return_value.reload_positions = AsyncMock()
            tracker.return_value.mark_to_market.return_value = stale
            client = TestClient(create_app(system, None, db, SimpleNamespace(cors_origins="")))
            first = client.get("/api/portfolio")
            self.assertEqual(first.status_code, 200)
            self.assertEqual(first.json()["status"], "verified_live")
            self.assertEqual(first.json()["available_cash"], "117.8123")
            rest.get_positions.side_effect = RuntimeError("fixture failed position read")
            failed = client.get("/api/portfolio")
            self.assertEqual(failed.status_code, 200, "Status document must survive the existing frontend proxy")
            self.assertEqual(failed.json()["status"], "unavailable")
            self.assertFalse(failed.json()["kalshi_connected"])
            self.assertIsNone(failed.json()["available_cash"])
            self.assertEqual(failed.json()["positions"], [])
            self.assertNotIn("verified_at", failed.json())
            tracker.assert_not_called()
            db.session.assert_not_called()

    def test_failed_positions_cannot_leave_a_partial_live_balance_or_old_db_holdings(self):
        from fastapi.testclient import TestClient
        from boi.api import create_app

        rest = rest_fixture()
        rest.get_positions.side_effect = RuntimeError("fixture failed position read")
        with patch("boi.portfolio.PortfolioTracker") as tracker:
            tracker.return_value.reload_positions = AsyncMock()
            tracker.return_value.mark_to_market.return_value = {
                "available_cash": "999.00", "positions": [{"ticker": "STALE-DB"}],
            }
            app = create_app(SimpleNamespace(rest=rest, books={}), None, MagicMock(), SimpleNamespace(cors_origins=""))
            response = TestClient(app).get("/api/portfolio")
            self.assertEqual(response.status_code, 200)
            result = response.json()
            self.assertFalse(result["kalshi_connected"])
            self.assertIsNone(result["available_cash"])
            self.assertEqual(result["positions"], [])
            self.assertEqual(result["status"], "unavailable")
            self.assertNotIn("verified_at", result)
