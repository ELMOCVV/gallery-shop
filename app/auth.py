"""Токен сессии админа: подписанная строка (без внешних библиотек)."""
import base64
import hashlib
import hmac
import json
import time

from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session

from .config import SECRET_KEY
from .db import get_db
from .models import Admin

TTL = 30 * 86400


def make_token(admin_id: int) -> str:
    payload = base64.urlsafe_b64encode(json.dumps({"a": admin_id, "e": int(time.time()) + TTL}).encode()).decode()
    sig = hmac.new(SECRET_KEY.encode(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def read_token(token: str) -> int | None:
    try:
        payload, sig = token.split(".", 1)
        good = hmac.new(SECRET_KEY.encode(), payload.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(good, sig):
            return None
        data = json.loads(base64.urlsafe_b64decode(payload))
        return data["a"] if data["e"] > time.time() else None
    except Exception:
        return None


def current_admin(authorization: str = Header(default=""), db: Session = Depends(get_db)) -> Admin:
    token = authorization.removeprefix("Bearer ").strip()
    aid = read_token(token) if token else None
    admin = db.get(Admin, aid) if aid else None
    if not admin:
        raise HTTPException(401, "Нужно войти")
    return admin
