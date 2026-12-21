"""FastAPI web and streaming API for Betting Intelligence OS."""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request, Security, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, SecretStr
from sqlalchemy import select

from .weatheredge_boundary import is_uncertified_weather
from .agents import AgentSystem
from .config import Settings, get_settings
from .db import Database, MarketRecord, OrderRecord, RecommendationRecord
from .events import EventBus
from .kalshi.auth import KalshiSigner
from .live_portfolio import read_live_portfolio
from .money import D

logger = logging.getLogger(__name__)
security_bearer = HTTPBearer(auto_error=False)


def create_app(
    agent_system: AgentSystem,
    bus: EventBus,
    db: Database,
    settings: Settings | None = None,
) -> FastAPI:
    cfg = settings or get_settings()
    app = FastAPI(
        title="Betting Intelligence OS",
        version="0.1.0",
        description="Institutional-Grade Real-Time AI Prediction and Trading Intelligence Platform for Kalshi",
    )

    origins = [o.strip() for o in cfg.cors_origins.split(",") if o.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins if origins else ["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def verify_admin(creds: HTTPAuthorizationCredentials = Security(security_bearer)) -> bool:
        if not cfg.admin_token or not cfg.admin_token.get_secret_value().strip():
            raise HTTPException(status_code=503, detail="Admin authorization is not configured")
        if not creds or not secrets.compare_digest(creds.credentials.encode(), cfg.admin_token.get_secret_value().encode()):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid admin token")
        return True

    # ---------------------------------------------------------------- Endpoints

    @app.get("/api/health")
    async def get_health():
        return {
            "status": "online",
            "is_halted": agent_system.risk_manager.is_halted,
            "halt_reason": agent_system.risk_manager.halt_reason,
            "utc_time": datetime.now(UTC).isoformat(),
            "feeds": agent_system.health_registry.snapshot(),
        }

    @app.get("/api/settings")
    async def get_public_settings():
        return cfg.public_view()

    @app.get("/api/best_trade")
    async def get_best_live_trade():
        """Prominently displays BEST LIVE TRADE RIGHT NOW or explains why NO QUALIFIED TRADE AVAILABLE."""
        best = agent_system.cio.best_live_opportunity
        if best and best.status == "active" and not is_uncertified_weather(best.payload):
            return {
                "available": True,
                "opportunity": best.payload,
                "created_at": best.created_at.isoformat(),
                "expires_at": best.expires_at.isoformat(),
                "status": "LIVE",
            }
        else:
            return {
                "available": False,
                "status": "NO QUALIFIED TRADE AVAILABLE",
                "reason": agent_system.cio.no_trade_reason,
                "checked_at": datetime.now(UTC).isoformat(),
            }

    @app.get("/api/opportunities")
    async def get_opportunities():
        """Leaderboard of active trade candidates ranked by conservative ROI."""
        recs = [r.payload for r in agent_system.cio.active_recommendations.values() if r.status == "active" and not is_uncertified_weather(r.payload)]
        recs.sort(key=lambda r: float(r.get("net_roi", 0)), reverse=True)
        return {"count": len(recs), "opportunities": recs}

    @app.get("/api/markets")
    async def get_markets(limit: int = 200, category: str | None = None, ticker: str | None = None):
        """List tracked markets with executable prices, or return market detail if ticker specified."""
        if ticker:
            return await get_market_detail(ticker)

        async with db.session() as s:
            # The table also retains expired contracts for historical review.
            # Filter them and the requested category before limiting the live list.
            stmt = select(MarketRecord).where(
                MarketRecord.status.in_(("active", "open")),
                MarketRecord.close_time > datetime.now(UTC),
                MarketRecord.result.is_(None) | (MarketRecord.result == ""),
            )
            if category and category.upper() != "ALL":
                stmt = stmt.where(MarketRecord.category == category)
            res = await s.execute(stmt.order_by(MarketRecord.updated_at.desc(), MarketRecord.ticker).limit(limit))
            markets = list(res.scalars().all())

        out = []
        for m in markets:
            book = agent_system.books.get(m.ticker)
            snap = book.get_snapshot(max_age_sec=cfg.max_rest_book_age_sec) if book else None
            # SQLite drops offsets. Recover the exchange's own zone only if
            # the stored wall time matches, never assume the server's zone.
            close = m.close_time
            if close and close.tzinfo is None:
                raw_close = (m.raw or {}).get("close_time")
                if isinstance(raw_close, str):
                    try:
                        exchange = datetime.fromisoformat(raw_close)
                        if exchange.replace(tzinfo=None) == close:
                            close = exchange
                    except ValueError:
                        pass
            out.append({
                "ticker": m.ticker,
                "title": m.title,
                "yes_sub_title": m.yes_sub_title,
                "category": m.category,
                "status": m.status,
                "close_time": close.isoformat() if close else None,
                "yes_bid": str(snap.best_yes_bid) if snap and snap.best_yes_bid else None,
                "yes_ask": str(snap.best_yes_ask) if snap and snap.best_yes_ask else None,
                "no_bid": str(snap.best_no_bid) if snap and snap.best_no_bid is not None else None,
                "no_ask": str(snap.best_no_ask) if snap and snap.best_no_ask is not None else None,
                "fetched_at": snap.last_updated_utc.isoformat() if snap and snap.last_updated_mono > 0 else None,
                "spread": str(snap.spread) if snap and snap.spread else None,
                "is_stale": snap.is_stale if snap else True,
            })
        return {"count": len(out), "markets": out}

    @app.get("/api/market/{ticker}")
    async def get_market_detail(ticker: str):
        async with db.session() as s:
            rec = await s.get(MarketRecord, ticker)
            if not rec:
                raise HTTPException(status_code=404, detail="Market not found")

        book = agent_system.books.get(ticker)
        snap = book.get_snapshot(max_age_sec=cfg.max_rest_book_age_sec) if book else None
        forecast = agent_system.forecaster.latest_forecasts.get(ticker)

        return {
            "ticker": rec.ticker,
            "title": rec.title,
            "category": rec.category,
            "status": rec.status,
            "close_time": rec.close_time.isoformat() if rec.close_time else None,
            "orderbook": {
                "yes_bids": [(str(l.price), str(l.qty)) for l in (snap.yes_bids[:10] if snap else [])],
                "yes_asks": [(str(l.price), str(l.qty)) for l in (snap.yes_asks[:10] if snap else [])],
                "best_yes_bid": str(snap.best_yes_bid) if snap and snap.best_yes_bid else None,
                "best_yes_ask": str(snap.best_yes_ask) if snap and snap.best_yes_ask else None,
                "spread": str(snap.spread) if snap and snap.spread else None,
                "is_stale": snap.is_stale if snap else True,
            },
            "forecast": {
                "p_yes": forecast.p_yes,
                "p_low": forecast.p_low,
                "p_high": forecast.p_high,
                "model": forecast.model,
                "independence": forecast.independence,
                "inputs": forecast.inputs,
            } if forecast else None,
        }

    @app.get("/api/agents")
    async def get_agents():
        """Command Center status of all 16 specialized agents."""
        return {"agents": agent_system.snapshot()}

    @app.get("/api/portfolio")
    async def get_portfolio():
        """Return only a freshly verified exchange account, never simulated DB balances."""
        # Keep a status document on HTTP 200 so configured frontend proxies forward
        # failures instead of silently switching to another account source.
        return await read_live_portfolio(agent_system.rest)

    @app.get("/api/calibration")
    async def get_calibration():
        """Model validation, Brier scores, and calibration statistics."""
        return await agent_system.validation.run_calibration_audit()

    @app.post("/api/orders")
    async def place_order(
        request: Request,
        _auth: bool = Depends(verify_admin),
    ):
        if cfg.execution_mode.value == "live":
            raise HTTPException(status_code=403, detail="Live execution is disabled in the research release")
        if agent_system.risk_manager.is_halted:
            raise HTTPException(status_code=403, detail="Central risk halt is active")
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Invalid order parameters")
        ticker = body.get("ticker")
        if is_uncertified_weather({"ticker": ticker}):
            raise HTTPException(status_code=403, detail="Weather research is not independently certified")
        side = body.get("side")
        contracts = Decimal(str(body.get("contracts", "1")))
        limit_price = Decimal(str(body.get("limit_price", "0.50")))

        if not ticker or side not in ("yes", "no"):
            raise HTTPException(status_code=400, detail="Invalid order parameters")

        order = await agent_system.execution.execute_order(
            ticker=ticker,
            side=side,
            contracts=contracts,
            limit_price=limit_price,
            recommendation_id=body.get("recommendation_id"),
        )
        return {
            "order_id": order.id,
            "status": order.status,
            "filled": order.filled,
            "avg_fill_price": order.avg_fill_price,
            "fees": order.fees,
        }

    @app.get("/api/kill_switch")
    async def get_kill_switch_status():
        return {
            "status": "HALTED" if agent_system.risk_manager.is_halted else "ACTIVE",
            "is_halted": agent_system.risk_manager.is_halted,
            "reason": agent_system.risk_manager.halt_reason,
            "time": datetime.now(UTC).isoformat(),
        }

    @app.post("/api/kill_switch")
    async def trigger_emergency_kill(
        _auth: bool = Depends(verify_admin),
    ):
        agent_system.risk_manager.trigger_safety_halt("Emergency Kill Switch triggered by operator")
        return {"status": "HALTED", "time": datetime.now(UTC).isoformat()}

    @app.post("/api/resume")
    @app.delete("/api/kill_switch")
    async def resume_trading(
        _auth: bool = Depends(verify_admin),
    ):
        agent_system.risk_manager.resume_trading()
        return {
            "status": "ACTIVE",
            "is_halted": False,
            "reason": "Trading resumed by operator; safety halt cleared",
            "time": datetime.now(UTC).isoformat(),
        }

    @app.get("/api/stream")
    async def sse_event_stream(request: Request):
        """Server-Sent Events stream for real-time frontend terminal updates."""
        q = bus.ui_subscribe()

        async def generator() -> AsyncGenerator[str, None]:
            try:
                # Send initial ping
                yield "event: connected\ndata: {}\n\n"
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        ev = await asyncio.wait_for(q.get(), timeout=20.0)
                        yield f"event: {ev['type']}\ndata: {json.dumps(ev)}\n\n"
                    except asyncio.TimeoutError:
                        yield "event: heartbeat\ndata: {}\n\n"
            finally:
                bus.ui_unsubscribe(q)

        return StreamingResponse(generator(), media_type="text/event-stream")

    @app.get("/api/settings/kalshi")
    async def get_kalshi_status():
        """Retrieve Kalshi connection status, masked key ID, and real balance if authenticated."""
        has_key = bool(agent_system.rest.signer)
        key_id = agent_system.rest.settings.kalshi_api_key_id
        masked = (key_id[:6] + "..." + key_id[-4:]) if key_id and len(key_id) > 10 else (key_id or "")
        balance = None
        if has_key:
            try:
                balance = await agent_system.rest.get_balance()
            except Exception as e:
                balance = {"error": str(e)}
        return {
            "connected": has_key,
            "key_id": masked,
            "balance": balance,
            "mode": cfg.execution_mode.value,
        }

    @app.post("/api/settings/kalshi")
    async def configure_kalshi(request: Request, _auth: bool = Depends(verify_admin)):
        """Verify and dynamically bind Kalshi API credentials."""
        body = await request.json()
        key_id = (body.get("key_id") or "").strip()
        private_key = (body.get("private_key") or "").strip()

        if not key_id or not private_key:
            raise HTTPException(status_code=400, detail="Key ID and Private Key are required")

        if "BEGIN" not in private_key:
            private_key_pem = f"-----BEGIN PRIVATE KEY-----\n{private_key}\n-----END PRIVATE KEY-----"
        else:
            private_key_pem = private_key

        try:
            signer = KalshiSigner(key_id=key_id, private_key_pem=private_key_pem)
            headers = signer.sign_headers("GET", "/trade-api/v2/portfolio/balance")
            url = f"{cfg.kalshi_rest_url}/portfolio/balance"
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(url, headers=headers)
                if resp.status_code == 200:
                    balance_data = resp.json()
                    # Apply credentials in-memory
                    agent_system.rest.signer = signer
                    agent_system.rest.settings.kalshi_api_key_id = key_id
                    agent_system.rest.settings.kalshi_private_key_pem = SecretStr(private_key_pem)

                    # Persist key safely to kalshi_key.pem and update .env
                    try:
                        key_file = Path("kalshi_key.pem")
                        key_file.write_text(private_key_pem.strip() + "\n", encoding="utf-8")
                        env_file = Path(".env")
                        if env_file.exists():
                            env_lines = env_file.read_text(encoding="utf-8").splitlines()
                            updated_lines = []
                            for eline in env_lines:
                                if eline.startswith("BOI_KALSHI_KEY_ID="):
                                    updated_lines.append(f'BOI_KALSHI_KEY_ID="{key_id}"')
                                elif eline.startswith("BOI_KALSHI_PRIVATE_KEY_PATH="):
                                    updated_lines.append('BOI_KALSHI_PRIVATE_KEY_PATH="kalshi_key.pem"')
                                else:
                                    updated_lines.append(eline)
                            env_file.write_text("\n".join(updated_lines) + "\n", encoding="utf-8")
                    except Exception as persist_err:
                        logger.warning("Could not persist key to disk: %s", persist_err)

                    return {
                        "success": True,
                        "connected": True,
                        "key_id": key_id[:8] + "...",
                        "balance": balance_data.get("balance", 0),
                        "balance_dollars": str((balance_data.get("balance", 0) / 100.0) if "balance" in balance_data else "0.00"),
                        "message": "Kalshi account authenticated successfully!",
                    }
                else:
                    return {
                        "success": False,
                        "connected": False,
                        "status_code": resp.status_code,
                        "error": resp.text,
                        "message": f"Kalshi authentication failed ({resp.status_code}): {resp.text}",
                    }
        except Exception as e:
            return {
                "success": False,
                "connected": False,
                "error": str(e),
                "message": f"Cryptographic validation error: {e}",
            }

    return app
