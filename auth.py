"""
Friday – authentication helpers

  - Password hashing with bcrypt
  - JWT tokens (signed, 7-day expiry)
  - FastAPI dependency to extract the current user from a request
"""

import os
from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import jwt
from fastapi import HTTPException, Request

JWT_SECRET = os.getenv("JWT_SECRET", "").strip() or "friday_fallback_secret_key_change_me"
JWT_ALGORITHM = "HS256"
JWT_EXPIRY_DAYS = 7
COOKIE_NAME = "friday_token"


# ---------------------------------------------------------------------------
# Password
# ---------------------------------------------------------------------------
def hash_password(plain: str) -> str:
    return bcrypt.hashpw(plain.encode(), bcrypt.gensalt()).decode()


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(plain.encode(), hashed.encode())
    except Exception:
        return False


# ---------------------------------------------------------------------------
# JWT
# ---------------------------------------------------------------------------
def create_token(user_id: str, email: str) -> str:
    payload = {
        "sub": str(user_id),
        "email": email,
        "exp": datetime.now(timezone.utc) + timedelta(days=JWT_EXPIRY_DAYS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def decode_token(token: str) -> Optional[dict]:
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        return None
    except jwt.PyJWTError:
        return None


# ---------------------------------------------------------------------------
# FastAPI dependency  –  use as:  user = Depends(current_user)
#                                 user = Depends(optional_user)
# ---------------------------------------------------------------------------
def current_user(request: Request) -> dict:
    """Raise 401 if no valid token cookie is present."""
    token = request.cookies.get(COOKIE_NAME, "")
    payload = decode_token(token) if token else None
    if not payload or not payload.get("sub"):
        raise HTTPException(status_code=401, detail="Not signed in. Please log in first.")
    return {"user_id": str(payload["sub"]), "email": payload["email"]}


def optional_user(request: Request) -> Optional[dict]:
    """Return user dict or None. Never raises."""
    token = request.cookies.get(COOKIE_NAME, "")
    payload = decode_token(token) if token else None
    if not payload or not payload.get("sub"):
        return None
    return {"user_id": str(payload["sub"]), "email": payload["email"]}
