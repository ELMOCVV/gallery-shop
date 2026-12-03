"""Сериализация и расчёт цены. Та же логика повторена в static/shared/render.js для витрины."""
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Admin, Category, Frame, Option, OptionValue, Product, ProductType, Promo, Setting

DEFAULT_SETTINGS = {
    "shop_name": "Woopikse Gallery",
    "tagline": "",
    "manager": "",  # пусто = берём MANAGER_USERNAME из переменных
    "about": "Печатаем на холсте и бумаге, натягиваем на подрамник, оформляем в рамки. Доставка по Украине.",
    "links": [
        {"title": "Telegram-канал", "url": "https://t.me/woopikse"},
        {"title": "TikTok", "url": "https://tiktok.com/"},
        {"title": "Отзывы", "url": "https://t.me/"},
    ],
    "currency": "грн",
    "avatar": "",  # ключ в хранилище; пусто = логотип по умолчанию static/app/avatar.jpg
}


def media_url(key: str | None) -> str | None:
    return f"/media/{key}" if key else None


def row(obj) -> dict:
    return {c.name: getattr(obj, c.name) for c in obj.__table__.columns}


def get_settings(db: Session) -> dict:
    out = dict(DEFAULT_SETTINGS)
    for s in db.scalars(select(Setting)):
        out[s.key] = s.value
    out["avatar_url"] = media_url(out["avatar"]) if out.get("avatar") else "/app/avatar.jpg"
    return out


def type_tree(db: Session) -> list[dict]:
    types = db.scalars(select(ProductType).order_by(ProductType.sort, ProductType.id)).all()
    options = db.scalars(select(Option).order_by(Option.sort, Option.id)).all()
    values = db.scalars(select(OptionValue).order_by(OptionValue.sort, OptionValue.id)).all()
    out = []
    for t in types:
        d = row(t)
        d["options"] = []
        for o in options:
            if o.type_id != t.id:
                continue
            od = row(o)
            od["values"] = [row(v) for v in values if v.option_id == o.id]
            d["options"].append(od)
        out.append(d)
    return out


def frames_list(db: Session) -> list[dict]:
    res = []
    for f in db.scalars(select(Frame).order_by(Frame.sort, Frame.id)):
        d = row(f)
        d["texture_url"] = media_url(f.texture_key)
        res.append(d)
    return res


def product_dict(p: Product, types_by_id: dict) -> dict:
    d = row(p)
    d.pop("created_at", None)
    d["created_at"] = p.created_at.isoformat() if p.created_at else None
    d["image_url"] = media_url(p.image_key)
    d["large_url"] = media_url(p.large_key)
    d["thumb_url"] = media_url(p.thumb_key)
    d["photos"] = [{"url": media_url(x.get("key")), "thumb": media_url(x.get("thumb"))} for x in (p.photos or [])]
    d["photo_keys"] = p.photos or []
    prices = [v for v in (p.prices or {}).values() if isinstance(v, (int, float)) and v > 0]
    d["min_price"] = min(prices) if prices else None
    return d


def active_promos(db: Session) -> list[dict]:
    today = date.today().isoformat()
    res = []
    for pr in db.scalars(select(Promo).where(Promo.is_active.is_(True)).order_by(Promo.sort, Promo.id)):
        if pr.starts_at and pr.starts_at > today:
            continue
        if pr.ends_at and pr.ends_at < today:
            continue
        d = row(pr)
        d["image_url"] = media_url(pr.image_key)
        res.append(d)
    return res


def categories(db: Session, only_active=True) -> list[dict]:
    q = select(Category).order_by(Category.sort, Category.id)
    if only_active:
        q = q.where(Category.is_active.is_(True))
    return [row(c) for c in db.scalars(q)]


def resolve_price(product: Product, ptype: dict, selection: dict[int, int]):
    """selection: {option_id: value_id}. Возвращает (цена | None, [(опция, значение)], ошибка)."""
    enabled = set(product.enabled_values or [])
    chosen_ids: set[int] = set()
    chosen = []
    key_ids = []
    delta = 0
    for o in ptype["options"]:
        vals = [v for v in o["values"] if v["id"] in enabled]
        if not vals:
            continue  # опция не используется в этом товаре
        if o["visible_if_value_id"] and o["visible_if_value_id"] not in chosen_ids:
            continue  # скрыта (например, рамка у Стандарта)
        vid = selection.get(o["id"])
        v = next((x for x in vals if x["id"] == vid), None)
        if not v:
            return None, chosen, f"Не выбрано: {o['name']}"
        chosen_ids.add(v["id"])
        chosen.append((o, v))
        if o["affects_price"]:
            key_ids.append(v["id"])
        else:
            delta += v.get("price_delta") or 0
    key = "-".join(str(i) for i in sorted(key_ids))
    base = (product.prices or {}).get(key)
    if not base:
        return None, chosen, "Такой вариант недоступен"
    return int(base) + delta, chosen, None


def is_admin(db: Session, user: dict) -> Admin | None:
    uid = user.get("id")
    uname = (user.get("username") or "").lower()
    for a in db.scalars(select(Admin)):
        if (a.telegram_id and a.telegram_id == uid) or (a.username and uname and a.username.lower() == uname):
            return a
    return None
