"""Своя аналитика витрины.

Телефон копит действия и шлёт их пачкой раз в 15 секунд. Сервер не пишет каждую пачку в базу сразу:
складывает в память и раз в 30 секунд записывает всё одним запросом в фоне — покупатель ничего не ждёт.
События старше KEEP_DAYS сворачиваются в итоги дня (an_daily) и удаляются.
"""
import asyncio
import re
import threading
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session

from .db import SessionLocal
from .models import AnDaily, AnEvent, Order, Product, Category

EVENTS = {"open", "tab", "view", "cart", "order", "cat", "other", "filter", "search", "cu", "link", "promo", "about"}
KEEP_DAYS = 120
MAX_BATCH = 60
MAX_QUEUE = 20000
KYIV = timezone(timedelta(hours=2))   # для разбивки по дням/часам; летнее время ±1 ч на итоги не влияет заметно

_queue: list[dict] = []
_lock = threading.Lock()
_ID = re.compile(r"^[A-Za-z0-9_-]{6,24}$")


def _i(x):
    try:
        v = int(x)
        return v if -10**9 < v < 10**9 else None
    except (TypeError, ValueError):
        return None


def accept(payload: dict) -> int:
    """Проверяет пачку и кладёт в очередь. Ничего не пишет в базу — это делает фон."""
    vid, sid = str(payload.get("vid", "")), str(payload.get("sid", ""))
    if not _ID.match(vid) or not _ID.match(sid):
        return 0
    evs = payload.get("events")
    if not isinstance(evs, list):
        return 0
    now = datetime.utcnow()
    rows = []
    for e in evs[:MAX_BATCH]:
        if not isinstance(e, dict) or e.get("e") not in EVENTS:
            continue
        age = _i(e.get("a")) or 0                    # сколько мс назад случилось (часам телефона не верим)
        age = min(max(age, 0), 3_600_000)
        val = e.get("v")
        val = re.sub(r"\s+", " ", str(val)).strip()[:80] if val not in (None, "") else None
        rows.append({"ts": now - timedelta(milliseconds=age), "vid": vid, "sid": sid, "ev": e["e"],
                     "pid": _i(e.get("p")), "cid": _i(e.get("c")), "val": val, "n": _i(e.get("n"))})
    with _lock:
        if len(_queue) + len(rows) <= MAX_QUEUE:
            _queue.extend(rows)
    return len(rows)


def flush() -> int:
    with _lock:
        rows = _queue[:]
        _queue.clear()
    if not rows:
        return 0
    try:
        with SessionLocal() as db:
            db.execute(insert(AnEvent), rows)
            db.commit()
    except Exception as ex:  # база недоступна — вернём в очередь и попробуем позже
        print("analytics flush failed:", ex)
        with _lock:
            if len(_queue) + len(rows) <= MAX_QUEUE:
                _queue[:0] = rows
        return 0
    return len(rows)


def rollup(db: Session):
    """Старые события → итоги дня, сами события удаляем."""
    edge = datetime.utcnow() - timedelta(days=KEEP_DAYS)
    old = db.execute(select(AnEvent.ts, AnEvent.vid, AnEvent.sid, AnEvent.ev).where(AnEvent.ts < edge)).all()
    if not old:
        return
    days = defaultdict(lambda: {"v": set(), "s": set(), "views": 0, "carts": 0, "orders": 0})
    for ts, vid, sid, ev in old:
        d = days[(ts.replace(tzinfo=timezone.utc).astimezone(KYIV)).strftime("%Y-%m-%d")]
        d["v"].add(vid); d["s"].add(sid)
        if ev == "view": d["views"] += 1
        elif ev == "cart": d["carts"] += 1
        elif ev == "order": d["orders"] += 1
    for day, d in days.items():
        r = db.get(AnDaily, day) or AnDaily(day=day, visitors=0, sessions=0, views=0, carts=0, orders=0)
        r.visitors += len(d["v"]); r.sessions += len(d["s"]); r.views += d["views"]; r.carts += d["carts"]; r.orders += d["orders"]
        db.add(r)
    db.execute(delete(AnEvent).where(AnEvent.ts < edge))
    db.commit()


async def loop():
    """Фон: раз в 30 с — записать очередь; раз в сутки — свернуть старое."""
    last_roll = 0.0
    while True:
        await asyncio.sleep(30)
        await asyncio.to_thread(flush)
        if time.time() - last_roll > 86400:
            last_roll = time.time()
            try:
                def _r():
                    with SessionLocal() as db:
                        rollup(db)
                await asyncio.to_thread(_r)
            except Exception as ex:
                print("analytics rollup failed:", ex)


# ---------------- сводка для админки ----------------

def _kyiv(ts: datetime) -> datetime:
    return ts.replace(tzinfo=timezone.utc).astimezone(KYIV)


def report(db: Session, days: int) -> dict:
    flush()   # чтобы последние полминуты тоже были видны
    days = max(1, min(int(days or 7), KEEP_DAYS))
    now_k = datetime.now(KYIV)
    start_k = (now_k - timedelta(days=days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)
    start = start_k.astimezone(timezone.utc).replace(tzinfo=None)
    rows = db.execute(select(AnEvent.ts, AnEvent.vid, AnEvent.sid, AnEvent.ev, AnEvent.pid, AnEvent.cid, AnEvent.val, AnEvent.n)
                      .where(AnEvent.ts >= start)).all()

    visitors, sessions = set(), set()
    by_day = defaultdict(lambda: {"v": set(), "s": set(), "orders": 0})
    hours = [0] * 24
    funnel_sets = {"open": set(), "view": set(), "cart": set(), "order": set()}
    p_view, p_cart = Counter(), Counter()
    p_view_s, p_cart_s = defaultdict(set), defaultdict(set)
    cats, filters, tabs, links, cu = Counter(), Counter(), Counter(), Counter(), Counter()
    searches, search_zero = Counter(), Counter()
    src_s, src_order = Counter(), Counter()
    sess_src, sess_start = {}, {}
    new_v = set()
    first_seen = {}
    for ts, vid, sid, ev, pid, cid, val, n in rows:
        k = _kyiv(ts)
        visitors.add(vid); sessions.add(sid)
        dk = k.strftime("%Y-%m-%d")
        by_day[dk]["v"].add(vid); by_day[dk]["s"].add(sid)
        if ev == "open":
            hours[k.hour] += 1
            sess_src[sid] = val or "прямой заход"
            funnel_sets["open"].add(sid)
            if n == 1:
                new_v.add(vid)
        elif ev == "view" and pid:
            p_view[pid] += 1; p_view_s[pid].add(sid); funnel_sets["view"].add(sid)
        elif ev == "cart":
            if pid:
                p_cart[pid] += 1; p_cart_s[pid].add(sid)
            funnel_sets["cart"].add(sid)
        elif ev == "order":
            funnel_sets["order"].add(sid); by_day[dk]["orders"] += 1
        elif ev in ("cat", "other"):
            cats[cid if ev == "cat" else "other"] += 1
        elif ev == "filter" and val:
            filters[val] += 1
        elif ev == "tab" and val:
            tabs[val] += 1
        elif ev == "link" and val:
            links[val] += 1
        elif ev == "cu" and val:
            cu[val] += 1
        elif ev == "search" and val:
            q = val.lower()
            searches[q] += 1
            if n == 0:
                search_zero[q] += 1
    for sid, s in sess_src.items():
        src_s[s] += 1
        if sid in funnel_sets["order"]:
            src_order[s] += 1

    # реальные заказы и проданные позиции — из заказов, а не из событий
    o_rows = db.scalars(select(Order).where(Order.created_at >= start)).all()
    sold = Counter()
    for o in o_rows:
        if o.status in ("cancelled", "draft", "skipped") or o.is_test:
            continue
        for it in (o.items or []):
            if it.get("product_id"):
                sold[it["product_id"]] += 1

    names = {p.id: p.title for p in db.scalars(select(Product))}
    cnames = {c.id: c.name for c in db.scalars(select(Category))}
    cnames["other"] = "«Другое»"
    pids = set(p_view) | set(p_cart) | set(sold)
    products = sorted(({"id": p, "title": names.get(p, f"#{p}"), "views": p_view[p], "visits": len(p_view_s[p]),
                        "carts": len(p_cart_s[p]), "sold": sold[p]} for p in pids if p in names),
                      key=lambda x: (-x["views"], -x["carts"]))
    day_list = []
    for i in range(days):
        dk = (start_k + timedelta(days=i)).strftime("%Y-%m-%d")
        d = by_day.get(dk)
        day_list.append({"day": dk, "visitors": len(d["v"]) if d else 0, "sessions": len(d["s"]) if d else 0,
                         "orders": d["orders"] if d else 0})
    return {
        "days": days,
        "totals": {"visitors": len(visitors), "new_visitors": len(new_v), "sessions": len(sessions),
                   "views": sum(p_view.values()), "orders": len(funnel_sets["order"]),
                   "real_orders": len([o for o in o_rows if o.status not in ("cancelled", "draft", "skipped") and not o.is_test])},
        "funnel": [{"step": "Открыли витрину", "n": len(funnel_sets["open"])},
                   {"step": "Смотрели картину", "n": len(funnel_sets["view"])},
                   {"step": "Положили в корзину", "n": len(funnel_sets["cart"])},
                   {"step": "Оформили заказ", "n": len(funnel_sets["order"])}],
        "by_day": day_list,
        "hours": hours,
        "products": products[:60],
        "categories": [{"name": cnames.get(c, f"#{c}"), "n": n} for c, n in cats.most_common(30)],
        "filters": [{"name": k, "n": v} for k, v in filters.most_common()],
        "tabs": [{"name": k, "n": v} for k, v in tabs.most_common()],
        "links": [{"name": k, "n": v} for k, v in links.most_common()],
        "custom": [{"name": k, "n": v} for k, v in cu.most_common()],
        "searches": [{"q": k, "n": v, "zero": search_zero.get(k, 0)} for k, v in searches.most_common(40)],
        "sources": [{"name": k, "sessions": v, "orders": src_order.get(k, 0)} for k, v in src_s.most_common(20)],
    }


# ---------------- умный порядок каталога ----------------
_POP = {"at": 0.0, "score": {}}


def popularity(db: Session, force: bool = False) -> dict[int, float]:
    """Интерес к картинам за 30 дней: просмотр 1, корзина 4, заказ 10; свежие действия весят больше
    (вес вдвое меньше каждую неделю). Пересчитывается раз в сутки."""
    if not force and _POP["score"] is not None and time.time() - _POP["at"] < 86400 and _POP["at"]:
        return _POP["score"]
    now = datetime.utcnow()
    since = now - timedelta(days=30)
    w = lambda ts: 0.5 ** (max(0.0, (now - ts).total_seconds()) / (7 * 86400))
    score: dict[int, float] = defaultdict(float)
    seen_cart = set()
    for ts, sid, ev, pid in db.execute(select(AnEvent.ts, AnEvent.sid, AnEvent.ev, AnEvent.pid)
                                       .where(AnEvent.ts >= since, AnEvent.ev.in_(("view", "cart")), AnEvent.pid.is_not(None))):
        if ev == "view":
            score[pid] += 1 * w(ts)
        elif (sid, pid) not in seen_cart:
            seen_cart.add((sid, pid)); score[pid] += 4 * w(ts)
    for o in db.scalars(select(Order).where(Order.created_at >= since)):
        if o.status in ("cancelled", "draft", "skipped") or o.is_test:
            continue
        for it in (o.items or []):
            if isinstance(it, dict) and it.get("product_id"):
                score[int(it["product_id"])] += 10 * w(o.created_at)
    _POP.update(at=time.time(), score=dict(score))
    return _POP["score"]
