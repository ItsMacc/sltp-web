# markets.py — Markets page data: strategy follows, cached news, precomputed signals.
#
# Follows are per account (JWT id). News and signals are shared tables that
# read as empty until the nightly jobs fill them; empty reads as [], never 500.

# -------- Imports --------
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

# Auth imports
from app.auth.jwt_auth import get_current_user

# Database imports
from app.turso import userdata

router = APIRouter()

SYMBOLS_MAX = 50


# -------- Request Bodies --------
class StrategyFollowIn(BaseModel):
    strategy_id: str = Field(description="Strategy id, e.g. 'adaptive-momentum'.")
    enabled: bool = True
    universe_mode: str = Field(default="watchlist_only")
    rebalance_on: bool = False
    rebalance_scope: str = Field(default="strategy_only")
    protect_watchlist: bool = True
    extra_symbols: list[str] = Field(default=[])


class FollowsIn(BaseModel):
    follows: list[StrategyFollowIn] = Field(default=[])


# -------- Endpoints --------
@router.get("/api/markets/follows")
async def get_follows(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return {"follows": userdata.get_strategy_follows(user["id"])}


@router.put("/api/markets/follows")
async def set_follows(
    body: FollowsIn,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    if len(body.follows) > 10:
        raise HTTPException(status_code=400, detail="At most 10 strategy follows.")
    return {
        "follows": userdata.set_strategy_follows(
            user["id"], [entry.model_dump() for entry in body.follows]
        )
    }


@router.get("/api/markets/news")
async def get_news(
    symbols: str = Query(default="", description="Comma-separated tickers."),
    days: int = Query(default=7, ge=1, le=30),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    _ = user  # shared table; auth required, no per-user filter.
    parts = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    if len(parts) > SYMBOLS_MAX:
        raise HTTPException(status_code=400, detail=f"At most {SYMBOLS_MAX} symbols.")
    return {"articles": userdata.get_news(parts, days)}


@router.get("/api/markets/signals")
async def get_signals(
    date: str | None = Query(default=None, description="YYYY-MM-DD, newest when empty."),
    strategy_id: str | None = Query(default=None),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    _ = user  # shared table; auth required, no per-user filter.
    if date is not None and (len(date) != 10 or date[4] != "-" or date[7] != "-"):
        raise HTTPException(status_code=400, detail="Date must be YYYY-MM-DD.")
    return {"signals": userdata.get_signals(date, strategy_id)}
