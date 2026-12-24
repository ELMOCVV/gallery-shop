import re
"""Сериализация и расчёт цены. Та же логика повторена в static/shared/render.js для витрины."""
from collections import Counter
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Admin, Category, Frame, Option, OptionValue, Order, Product, ProductType, Promo, Setting

DEFAULT_SETTINGS = {
    "shop_name": "Woopikse Gallery",
    "tagline": "",
    "manager": "",  # пусто = берём MANAGER_USERNAME из переменных
    "about": "",
    "links": [
        {"title": "Telegram", "url": "https://t.me/woopiksegallery"},
        {"title": "TikTok", "url": "https://www.tiktok.com/@woopiksegallery"},
        {"title": "Отзывы", "url": "https://t.me/woopiksegallery/29"},
    ],
    "currency": "грн",
    "avatar": "",  # ключ в хранилище; пусто = логотип по умолчанию static/app/avatar.jpg
    "hits_count": 6,   # сколько картин в «Хитах продаж»
    "hits_days": 30,   # за сколько последних дней считать заказы
    "new_days": 3,     # сколько дней у картины метка NEW и место вверху каталога
    "auto_sort": True,  # каталог раз в сутки раскладывается по интересу покупателей (новинки — всегда сверху)
    "gift_max": 1500,  # подарок по акции 1+1=3 — любая картина до этой цены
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


def type_tree(db: Session, public: bool = False) -> list[dict]:
    """public — для витрины и проверки заказа: без скрытых рамок."""
    types = db.scalars(select(ProductType).order_by(ProductType.sort, ProductType.id)).all()
    options = db.scalars(select(Option).order_by(Option.sort, Option.id)).all()
    values = db.scalars(select(OptionValue).order_by(OptionValue.sort, OptionValue.id)).all()
    if public:
        hidden = set(db.scalars(select(Frame.id).where(Frame.is_active.is_(False))))
        values = [v for v in values if not (v.frame_id and v.frame_id in hidden)]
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


def frames_list(db: Session, public: bool = False) -> list[dict]:
    """public — для витрины: без скрытых рамок и без кодов поставщика."""
    res = []
    for f in db.scalars(select(Frame).order_by(Frame.sort, Frame.id)):
        if public and f.is_active is False:
            continue
        d = row(f)
        if public:
            d.pop("code", None)
        d["texture_url"] = media_url(f.texture_key)
        res.append(d)
    return res


def product_dict(p: Product, types_by_id: dict) -> dict:
    d = row(p)
    d.pop("created_at", None)
    d["created_at"] = p.created_at.isoformat() if p.created_at else None
    # чистый исходник наружу не отдаём: «картинка» витрины — большая версия с водяным знаком
    d["image_url"] = media_url(p.large_key or p.image_key)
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


WORK_RE = re.compile(r"\s*№\s*\d+\s*$")


def work_name(title: str) -> str:
    """Фильм или сериал по названию картины: «Sopranos №21» → «Sopranos»."""
    return WORK_RE.sub("", (title or "").strip()).strip()


def categories(db: Session, only_active=True) -> list[dict]:
    q = select(Category).order_by(Category.sort, Category.id)
    if only_active:
        q = q.where(Category.is_active.is_(True))
    cats = db.scalars(q).all()
    prods = db.scalars(select(Product).where(Product.is_active.is_(True)).order_by(Product.sort, Product.id.desc())).all()
    by_id = {p.id: p for p in prods}
    out = []
    for c in cats:
        # обложка: своя загруженная → выбранная картина → первая картина категории
        if c.cover_key:
            url = thumb = media_url(c.cover_key)
        else:
            p = by_id.get(c.cover_product_id) or next((p for p in prods if p.category_id == c.id and p.large_key), None)
            url = media_url(p.large_key) if p else None
            thumb = media_url(p.thumb_key or p.large_key) if p else None
        # лёгкая обложка (превью 600px) — для маленьких плиток, чтобы телефону не декодировать большие картинки
        out.append(row(c) | {"cover_url": url, "cover_thumb_url": thumb})
    return out


def order_counts(db: Session, days: int) -> Counter:
    """Сколько раз каждая картина попадала в заказы за последние дни. Видно только в админке."""
    since = datetime.utcnow() - timedelta(days=max(1, int(days or 30)))
    cnt = Counter()
    # хиты — по настоящим заказам: неотправленные и отменённые не считаем
    for o in db.scalars(select(Order).where(Order.created_at >= since, Order.status.not_in(("draft", "cancelled", "skipped")))):
        if o.is_test:   # тестовые заказы своих в хиты не идут
            continue
        ids = {i.get("product_id") for i in (o.items or []) if isinstance(i, dict)} or {o.product_id}
        for pid in ids:
            if pid:
                cnt[int(pid)] += 1
    return cnt


def hit_ids(db: Session, settings: dict, products: list[Product]) -> list[int]:
    """Хиты: сначала закреплённые вручную, потом самые заказываемые. Скрытые — никогда."""
    n = max(0, int(settings.get("hits_count") or 6))
    # порядок закреплённых задаётся в админке (hits_order); новые закреплённые — в конце,
    # между собой — как в списке товаров админки (одинаково и на витрине, и в админке)
    order = {pid: i for i, pid in enumerate(settings.get("hits_order") or [])}
    pinned = [p.id for p in sorted((p for p in products if p.hit == "pin"),
                                   key=lambda p: (order.get(p.id, 10 ** 6), p.sort or 0, -p.id))]
    cnt = order_counts(db, settings.get("hits_days") or 30)
    ok = {p.id for p in products if p.hit not in ("pin", "hide")}
    auto = [pid for pid, c in cnt.most_common() if pid in ok and c > 0]
    return (pinned + auto)[:n]


def new_ids(settings: dict, products: list[Product]) -> list[int]:
    since = datetime.utcnow() - timedelta(days=max(1, int(settings.get("new_days") or 30)))
    fresh = [p for p in products if p.created_at and p.created_at >= since]
    return [p.id for p in sorted(fresh, key=lambda p: p.created_at, reverse=True)]


# ---------- скидки с таймером ----------
# Настройка sale: {"active": bool, "ends_at": "2026-12-31T21:59:59Z", "product_ids": [1, 8], "prices": {"1:6:3000": 2799}, "pics": [1, 8]}.
# Ключ цены — «тип:значения без размера:обычная цена», поэтому правило действует на все размеры с этой ценой.
# Обычную цену картины поменяли — правило к ней больше не подходит, и картина продаётся без скидки.

def sale_left_ms(sale: dict | None) -> int:
    """Сколько миллисекунд ещё идёт скидка; 0 — выключена или закончилась."""
    if not isinstance(sale, dict) or not sale.get("active"):
        return 0
    try:
        end = datetime.fromisoformat(str(sale.get("ends_at") or "").replace("Z", "+00:00"))
    except ValueError:
        return 0
    if end.tzinfo is None:
        end = end.replace(tzinfo=timezone.utc)
    return max(0, int((end - datetime.now(timezone.utc)).total_seconds() * 1000))


def sale_group(ptype: dict, key: str, price) -> str:
    ids = set(key.split("-"))
    vals = sorted(v["id"] for o in ptype["options"] if o["affects_price"] and o["kind"] != "size"
                  for v in o["values"] if str(v["id"]) in ids)
    return f"{ptype['id']}:{'-'.join(map(str, vals))}:{int(price)}"


def sale_prices(sale: dict | None, product: Product, ptype: dict | None) -> dict:
    """Цены со скидкой для картины: {"2-6": 2799}. Пусто — скидки нет."""
    if not ptype or not sale_left_ms(sale) or product.id not in (sale.get("product_ids") or []):
        return {}
    rules = sale.get("prices") or {}
    out = {}
    for key, was in (product.prices or {}).items():
        now = rules.get(sale_group(ptype, key, was)) if was else None
        if now and 0 < now < was:
            out[key] = now
    return out


def resolve_price(product: Product, ptype: dict, selection: dict[int, int], prices: dict | None = None):
    """selection: {option_id: value_id}. Возвращает (цена | None, [(опция, значение)], ошибка).
    prices — другие цены вместо обычных (со скидкой)."""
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
    base = ((product.prices or {}) if prices is None else prices).get(key)
    if not base:
        return None, chosen, "Такой вариант недоступен"
    return int(base) + delta, chosen, None
