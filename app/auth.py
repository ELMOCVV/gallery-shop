"""Авторизация админов.

Два способа входа, оба опираются на подпись Telegram — пароля нет, подобрать нечего:

1. Из Mini App: каждый запрос несёт заголовок X-Telegram-Init-Data — подписанные Telegram данные
   запуска. Сервер проверяет подпись ботом на КАЖДЫЙ запрос. Токенов нет, украсть нечего.
2. С компьютера: кнопка «Войти через Telegram» → сервер ставит cookie HttpOnly (JS её не видит,
   XSS не утащит), SameSite=Strict, Secure, живёт 12 часов. Изменения требуют заголовок
   X-Requested-With (защита от CSRF). «Выйти везде» отзывает все сессии сразу.

Админ привязан к Telegram id. Юзернейм используется только один раз — чтобы узнать id при первом входе.
"""
import base64
import hashlib
import hmac
import json
import time
from collections import defaultdict, deque

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import tg
from .config import SECRET_KEY
from .db import get_db
from .models import Admin

COOKIE = "adm"
SESSION_TTL = 12 * 3600          # сессия на компьютере
INIT_DATA_MAX_AGE = 12 * 3600    # подпись из Mini App старше 12 часов не принимаем
CSRF_HEADER = "x-requested-with"


# ---------------- сессия (компьютер) ----------------

def _sign(payload: str) -> str:
    return hmac.new(SECRET_KEY.encode(), payload.encode(), hashlib.sha256).hexdigest()


def make_session(admin: Admin) -> str:
    data = {"a": admin.id, "v": admin.token_version or 0, "e": int(time.time()) + SESSION_TTL}
    payload = base64.urlsafe_b64encode(json.dumps(data).encode()).decode()
    return f"{payload}.{_sign(payload)}"


def read_session(token: str) -> dict | None:
    try:
        payload, sig = token.split(".", 1)
        if not hmac.compare_digest(_sign(payload), sig):
            return None
        data = json.loads(base64.urlsafe_b64decode(payload))
        return data if data["e"] > time.time() else None
    except Exception:
        return None


def set_session_cookie(response, admin: Admin):
    response.set_cookie(COOKIE, make_session(admin), max_age=SESSION_TTL, httponly=True,
                        secure=True, samesite="strict", path="/")


def clear_session_cookie(response):
    response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="strict")


# ---------------- кто админ ----------------

def find_admin(db: Session, user: dict) -> Admin | None:
    """Строго по id. Юзернейм — только для админа, который ещё ни разу не входил (id не привязан)."""
    uid = user.get("id")
    if not uid:
        return None
    admins = db.scalars(select(Admin)).all()
    for a in admins:
        if a.telegram_id and a.telegram_id == uid:
            return a
    uname = (user.get("username") or "").lower()
    if uname:
        for a in admins:
            if not a.telegram_id and a.username and a.username.lower() == uname:
                a.telegram_id = uid          # привязываем навсегда — дальше только по id
                db.commit()
                return a
    return None


# ---------------- простой лимит запросов ----------------

_hits: dict[str, deque] = defaultdict(deque)


def rate_limit(key: str, limit: int, window: int):
    now = time.time()
    q = _hits[key]
    while q and q[0] < now - window:
        q.popleft()
    if len(q) >= limit:
        raise HTTPException(429, "Слишком часто. Подождите немного.")
    q.append(now)


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() or (request.client.host if request.client else "?")


# ---------------- зависимость для всех /api/admin* ----------------

def current_admin(request: Request, db: Session = Depends(get_db)) -> Admin:
    # 1) Mini App: подпись Telegram в заголовке
    init_data = request.headers.get("x-telegram-init-data", "")
    if init_data:
        user = tg.verify_init_data(init_data, max_age=INIT_DATA_MAX_AGE)
        admin = find_admin(db, user) if user else None
        if not admin:
            raise HTTPException(403, "Нет доступа")
        return admin

    # 2) Компьютер: cookie-сессия
    data = read_session(request.cookies.get(COOKIE, ""))
    admin = db.get(Admin, data["a"]) if data else None
    if not admin or (admin.token_version or 0) != data.get("v"):
        raise HTTPException(401, "Нужно войти")
    if request.method not in ("GET", "HEAD") and request.headers.get(CSRF_HEADER) != "gallery-admin":
        raise HTTPException(403, "Запрос отклонён")
    return admin
