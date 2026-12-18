"""Telegram: проверка подписи Mini App / Login Widget, отправка сообщений ботом."""
import hashlib
import hmac
import json
import time
from urllib.parse import parse_qsl

import httpx

from .config import BOT_TOKEN, BOT_USERNAME

API = f"https://api.telegram.org/bot{BOT_TOKEN}"
_bot_username = BOT_USERNAME


def verify_init_data(init_data: str, max_age: int = 86400) -> dict | None:
    """Проверка initData из Telegram.WebApp. Возвращает user или None."""
    if not init_data or not BOT_TOKEN:
        return None
    pairs = dict(parse_qsl(init_data, keep_blank_values=True))
    received = pairs.pop("hash", "")
    check = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    secret = hmac.new(b"WebAppData", BOT_TOKEN.encode(), hashlib.sha256).digest()
    calc = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(calc, received):
        return None
    try:
        if time.time() - int(pairs.get("auth_date", "0")) > max_age:
            return None
    except ValueError:
        return None
    try:
        return json.loads(pairs.get("user", "{}"))
    except ValueError:
        return None


def verify_login_widget(data: dict, max_age: int = 86400) -> dict | None:
    """Проверка данных кнопки «Войти через Telegram»."""
    if not BOT_TOKEN:
        return None
    data = {k: str(v) for k, v in data.items() if v is not None}
    received = data.pop("hash", "")
    check = "\n".join(f"{k}={v}" for k, v in sorted(data.items()))
    secret = hashlib.sha256(BOT_TOKEN.encode()).digest()
    calc = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(calc, received):
        return None
    try:
        if time.time() - int(data.get("auth_date", "0")) > max_age:
            return None
        int(data["id"])
    except (ValueError, KeyError):
        return None
    return {"id": int(data["id"]), "username": data.get("username", ""),
            "first_name": data.get("first_name", ""), "last_name": data.get("last_name", "")}


async def call(method: str, **params) -> dict:
    if not BOT_TOKEN:
        return {"ok": False, "description": "BOT_TOKEN не задан"}
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.post(f"{API}/{method}", json=params)
            return r.json()
    except Exception as e:  # сеть/телеграм недоступен — заказ всё равно не теряем, он в базе
        return {"ok": False, "description": str(e)}


async def call_file(method: str, field: str, data: bytes, filename: str, **params) -> dict:
    """Метод с файлом (sendPhoto и т.п.): файл уходит в Telegram напрямую с сервера."""
    if not BOT_TOKEN:
        return {"ok": False, "description": "BOT_TOKEN не задан"}
    form = {k: (json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else str(v)) for k, v in params.items() if v is not None}
    try:
        async with httpx.AsyncClient(timeout=60) as c:
            r = await c.post(f"{API}/{method}", data=form, files={field: (filename, data)})
            return r.json()
    except Exception as e:
        return {"ok": False, "description": str(e)}


async def bot_username() -> str:
    global _bot_username
    if not _bot_username:
        r = await call("getMe")
        if r.get("ok"):
            _bot_username = r["result"]["username"]
    return _bot_username
