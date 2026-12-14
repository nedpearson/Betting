"""Research release authorization checks with no network or exchange credentials."""
from types import SimpleNamespace
from unittest.mock import AsyncMock
from fastapi.testclient import TestClient
from boi.api import create_app
from boi.config import Settings

def client(token=None, mode="intelligence", halted=False):
    execution = SimpleNamespace(execute_order=AsyncMock())
    system = SimpleNamespace(execution=execution, risk_manager=SimpleNamespace(is_halted=halted))
    cfg = Settings(_env_file=None, admin_token=token, execution_mode=mode)
    return TestClient(create_app(system, None, None, cfg)), execution

def order(c, ticker="KXBTC-TEST", token=None):
    headers = {"Authorization": "Bearer "+token} if token else {}
    return c.post("/api/orders", json={"ticker": ticker, "side": "yes", "contracts": "1", "limit_price": "0.50"}, headers=headers)

def test_missing_admin_configuration_is_not_authorization():
    c, e = client()
    assert order(c).status_code == 503
    assert c.post("/api/settings/kalshi", json={}).status_code == 503
    e.execute_order.assert_not_called()

def test_missing_or_wrong_admin_is_rejected():
    c, e = client("fixture-admin")
    assert order(c).status_code == 401
    assert order(c, token="wrong").status_code == 401
    e.execute_order.assert_not_called()

def test_uncertified_weather_is_rejected():
    c, e = client("fixture-admin")
    assert order(c, ticker="KXHIGHCHI-TEST", token="fixture-admin").status_code == 403
    e.execute_order.assert_not_called()

def test_live_execution_remains_disabled():
    c, e = client("fixture-admin", mode="live")
    assert order(c, token="fixture-admin").status_code == 403
    e.execute_order.assert_not_called()

def test_central_halt_rejects_order():
    c, e = client("fixture-admin", halted=True)
    assert order(c, token="fixture-admin").status_code == 403
    e.execute_order.assert_not_called()
