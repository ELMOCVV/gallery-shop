"""Промокоды: проверка, скидка, отметка об использовании. Всё считает сервер — клиенту не верим."""
import re
import secrets
from datetime import date, datetime

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import PromoCode

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"      # без 0/O и 1/I, чтобы не путали
CODE_RE = re.compile(r"^[A-ZА-ЯЁІЇЄҐ0-9-]{3,30}$")
MAX_PERCENT, MAX_FIXED = 90, 100000


def norm(code) -> str:
    return re.sub(r"\s+", "", str(code or "")).upper()


def new_code(db: Session) -> str:
    while True:
        c = "WG-" + "".join(secrets.choice(ALPHABET) for _ in range(5))
        if not db.scalar(select(PromoCode.id).where(PromoCode.code == c)):
            return c


def status(c: PromoCode) -> str:
    """active — можно применить; used — лимит исчерпан; expired — срок прошёл; off — выключен."""
    if c.max_uses and c.used_count >= c.max_uses:
        return "used"
    if c.expires_at and c.expires_at < date.today().isoformat():
        return "expired"
    if not c.is_active:
        return "off"
    return "active"


def label(c: PromoCode, cur: str = "грн") -> str:
    return f"−{c.value}%" if c.kind == "percent" else f"−{c.value} {cur}"


def discount(c: PromoCode, total: int) -> int:
    if c.kind == "percent":
        return total * c.value // 100
    return min(c.value, total)


def find(db: Session, code: str, lock: bool = False) -> PromoCode:
    """Промокод, который можно применить, иначе понятная ошибка. lock — строка блокируется до конца заказа
    (в Postgres два одновременных заказа не потратят один одноразовый код дважды)."""
    code = norm(code)
    q = select(PromoCode).where(PromoCode.code == code)
    c = db.scalars(q.with_for_update() if lock else q).first() if CODE_RE.match(code) else None
    if not c:
        raise HTTPException(400, "Такого промокода нет")
    st = status(c)
    if st == "used":
        raise HTTPException(400, "Этот промокод уже использован")
    if st != "active":
        raise HTTPException(400, "Промокод больше не действует")
    return c


def public(c: PromoCode, cur: str = "грн") -> dict:
    return {"code": c.code, "kind": c.kind, "value": c.value, "label": label(c, cur)}


def use(c: PromoCode, order_id: int, user: dict):
    who = user.get("username") and "@" + user["username"] or " ".join(
        x for x in [user.get("first_name"), user.get("last_name")] if x) or str(user.get("id") or "")
    c.uses = [*(c.uses or []), {"order_id": order_id, "user": who, "at": datetime.utcnow().isoformat(timespec="minutes")}]
    c.used_count = len(c.uses)


def release(c: PromoCode, order_id: int):
    """Заказ отменили — код снова можно применить."""
    c.uses = [u for u in (c.uses or []) if u.get("order_id") != order_id]
    c.used_count = len(c.uses)


def admin_row(c: PromoCode) -> dict:
    return {"id": c.id, "code": c.code, "kind": c.kind, "value": c.value, "single": c.single,
            "max_uses": c.max_uses, "used_count": c.used_count, "expires_at": c.expires_at,
            "is_active": c.is_active, "note": c.note, "uses": c.uses or [], "status": status(c),
            "label": label(c), "created_at": c.created_at.isoformat() if c.created_at else None}


def clean(data: dict, partial: bool = False) -> dict:
    """Проверка полей из админки."""
    out = {}
    if "kind" in data or not partial:
        out["kind"] = data.get("kind") if data.get("kind") in ("percent", "fixed") else "percent"
    if "value" in data or not partial:
        try:
            v = int(data.get("value"))
        except (TypeError, ValueError):
            raise HTTPException(400, "Укажите размер скидки")
        kind = out.get("kind") or data.get("_kind") or "percent"
        hi = MAX_PERCENT if kind == "percent" else MAX_FIXED
        if not 1 <= v <= hi:
            raise HTTPException(400, f"Скидка — от 1 до {hi}{'%' if kind == 'percent' else ' грн'}")
        out["value"] = v
    if "expires_at" in data:
        e = str(data.get("expires_at") or "").strip()
        if e and not re.match(r"^\d{4}-\d{2}-\d{2}$", e):
            raise HTTPException(400, "Неверная дата")
        out["expires_at"] = e or None
    if "max_uses" in data:
        m = data.get("max_uses")
        try:
            out["max_uses"] = int(m) if m not in (None, "") else None
        except (TypeError, ValueError):
            raise HTTPException(400, "Лимит — число")
        if out["max_uses"] is not None and out["max_uses"] < 1:
            out["max_uses"] = None
    if "note" in data:
        out["note"] = str(data.get("note") or "")[:200]
    if "is_active" in data:
        out["is_active"] = bool(data.get("is_active"))
    return out
