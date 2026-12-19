"""Посты в канал от имени бота: фото + текст + кнопки, сразу или по расписанию, с правкой уже вышедших."""
import asyncio
import html
import re
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import storage, tg
from .models import ChannelPost, Product

CAPTION_MAX = 1024   # подпись под фото
TEXT_MAX = 4096      # пост без фото


def to_html(text: str) -> str:
    """Текст из админки → HTML для Telegram: всё экранируем, **так** — жирным, __так__ — курсивом."""
    t = html.escape(text or "", quote=False)
    t = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", t, flags=re.S)
    t = re.sub(r"__(.+?)__", r"<i>\1</i>", t, flags=re.S)
    return t


def visible_len(text: str) -> int:
    return len(re.sub(r"\*\*|__", "", text or ""))


async def keyboard(post: ChannelPost, settings: dict) -> dict | None:
    """Кнопки под постом. Ссылки на витрину — t.me/бот?startapp=…: открывают мини-апп сразу, без чата с ботом."""
    bot = await tg.bot_username()
    rows = []
    for b in post.buttons or []:
        kind, text = b.get("kind"), (b.get("text") or "").strip()
        if not text:
            continue
        if kind == "product" and post.product_id:
            url = f"https://t.me/{bot}?startapp=p{post.product_id}"
        elif kind == "app":
            url = f"https://t.me/{bot}?startapp=post{post.id}"   # метка поста — видно в аналитике
        elif kind == "manager":
            m = (settings.get("manager") or "").lstrip("@")
            if not m:
                continue
            url = f"https://t.me/{m}"
        else:
            url = (b.get("url") or "").strip()
            if not re.match(r"^(https?://|tg://)", url):
                continue
        rows.append([{"text": text[:60], "url": url}])
    return {"inline_keyboard": rows} if rows else None


async def send(db: Session, post: ChannelPost, settings: dict) -> bool:
    chat = (settings.get("post_channel") or "").strip()
    if not chat:
        post.status, post.error = "error", "Не указан канал (Посты → «Канал для постов»)"
        db.commit()
        return False
    kb = await keyboard(post, settings)
    body = to_html(post.text)
    common = {"chat_id": chat, "parse_mode": "HTML"}
    if kb:
        common["reply_markup"] = kb
    if post.photo_key:
        got = storage.get(post.photo_key)
        if not got:
            post.status, post.error = "error", "Фото не найдено в хранилище"
            db.commit()
            return False
        r = await tg.call_file("sendPhoto", "photo", got[0], post.photo_key.rsplit("/", 1)[-1], caption=body, **common)
    else:
        r = await tg.call("sendMessage", text=body, link_preview_options={"is_disabled": True}, **common)
    if not r.get("ok"):
        post.status, post.error = "error", r.get("description", "Telegram не принял пост")
        db.commit()
        return False
    msg = r["result"]
    post.status, post.error, post.sent_at = "sent", "", datetime.utcnow()
    post.chat_id, post.message_id = str(msg["chat"]["id"]), msg["message_id"]
    db.commit()
    if post.pin:
        await tg.call("pinChatMessage", chat_id=post.chat_id, message_id=post.message_id, disable_notification=True)
    return True


async def edit(db: Session, post: ChannelPost, settings: dict) -> dict:
    """Правка вышедшего поста: текст (подпись) и кнопки. Фото у вышедшего поста не меняем.
    Пост кента (кнопки прикреплены ботом) — меняем только кнопки, его текст с премиум-эмодзи не трогаем."""
    if post.attached:
        r = await attach_buttons(post, settings)
        ok = r.get("ok") or "not modified" in (r.get("description") or "")
        return {"ok": True} if ok else {"ok": False, "error": r.get("description", "Telegram не принял правку")}
    kb = await keyboard(post, settings) or {"inline_keyboard": []}
    body = to_html(post.text)
    base = {"chat_id": post.chat_id, "message_id": post.message_id, "parse_mode": "HTML", "reply_markup": kb}
    if post.photo_key:
        r = await tg.call("editMessageCaption", caption=body, **base)
    else:
        r = await tg.call("editMessageText", text=body, link_preview_options={"is_disabled": True}, **base)
    if not r.get("ok") and "not modified" not in (r.get("description") or ""):
        return {"ok": False, "error": r.get("description", "Telegram не принял правку")}
    if post.pin:
        await tg.call("pinChatMessage", chat_id=post.chat_id, message_id=post.message_id, disable_notification=True)
    return {"ok": True}


async def scheduler(session_factory, get_settings):
    """Раз в 30 секунд выпускает запланированные посты, время которых пришло."""
    while True:
        await asyncio.sleep(30)
        try:
            with session_factory() as db:
                due = db.scalars(select(ChannelPost).where(ChannelPost.status == "scheduled",
                                                           ChannelPost.send_at <= datetime.utcnow())).all()
                if due:
                    settings = get_settings(db)
                    for p in due:
                        await send(db, p, settings)
        except Exception as e:
            print("posts scheduler:", e, flush=True)


def product_photo_options(p: Product) -> list[dict]:
    """Какие фото можно взять для поста о картине."""
    out = []
    if p.image_key:   # по умолчанию — чистое фото, без водяного знака
        out.append({"key": p.image_key, "label": "Фото картины (без водяного знака)"})
    if p.large_key:
        out.append({"key": p.large_key, "label": "С водяным знаком"})
    for i, ph in enumerate(p.photos or []):
        if ph.get("key"):
            out.append({"key": ph["key"], "label": f"Реальное фото {i + 1}"})
    return out


# ---------- черновик в личке бота: «Опубликовать» / «Изменить текст» / «Удалить» ----------

def _draft_kb(post: ChannelPost, url_kb: dict | None) -> dict:
    rows = list((url_kb or {}).get("inline_keyboard", []))
    rows.append([{"text": "✅ Опубликовать", "callback_data": f"post:pub:{post.id}"},
                 {"text": "✏️ Изменить текст", "callback_data": f"post:edit:{post.id}"}])
    rows.append([{"text": "🗑 Удалить черновик", "callback_data": f"post:del:{post.id}"}])
    return {"inline_keyboard": rows}


async def send_draft(db: Session, post: ChannelPost, settings: dict, admins: list) -> int:
    """Черновик поста — каждому админу в личку бота. Возвращает, скольким ушло."""
    kb = _draft_kb(post, await keyboard(post, settings))
    body = to_html(post.text)
    got = storage.get(post.photo_key) if post.photo_key else None
    out = []
    for a in admins:
        if not a.telegram_id:
            continue
        head = {"chat_id": a.telegram_id, "parse_mode": "HTML", "reply_markup": kb}
        if got:
            r = await tg.call_file("sendPhoto", "photo", got[0], post.photo_key.rsplit("/", 1)[-1], caption=body, **head)
        else:
            r = await tg.call("sendMessage", text=body, link_preview_options={"is_disabled": True}, **head)
        if r.get("ok"):
            out.append([str(a.telegram_id), r["result"]["message_id"]])
    post.status, post.previews, post.error = "draft", out, "" if out else "Бот не смог прислать черновик (админы нажали /start в боте?)"
    db.commit()
    return len(out)


async def refresh_drafts(post: ChannelPost, settings: dict, note: str = ""):
    """Обновить черновики у админов: новый текст/кнопки, или (note) — итог без кнопок управления."""
    body = to_html(post.text) + (f"\n\n<b>{html.escape(note)}</b>" if note else "")
    kb = {"inline_keyboard": []} if note else _draft_kb(post, await keyboard(post, settings))
    for chat, mid in post.previews or []:
        base = {"chat_id": chat, "message_id": mid, "parse_mode": "HTML", "reply_markup": kb}
        if post.photo_key:
            await tg.call("editMessageCaption", caption=body[:1024], **base)
        else:
            await tg.call("editMessageText", text=body, link_preview_options={"is_disabled": True}, **base)


def entities_to_markup(text: str, entities: list | None) -> str:
    """Текст из Telegram с жирным/курсивом → наша разметка **жирный**, __курсив__."""
    if not entities:
        return text
    u16 = text.encode("utf-16-le")
    marks = []
    for e in entities:
        m = {"bold": "**", "italic": "__"}.get(e.get("type"))
        if m:
            marks.append((e["offset"], e["offset"] + e["length"], m))
    out, pos = [], 0
    events = sorted([(a, m, 0) for a, b, m in marks] + [(b, m, 1) for a, b, m in marks], key=lambda x: (x[0], -x[2]))
    for off, m, _ in events:
        out.append(u16[pos * 2: off * 2].decode("utf-16-le")); out.append(m); pos = off
    out.append(u16[pos * 2:].decode("utf-16-le"))
    return "".join(out)


# ---------- кнопки к посту, который кент опубликовал сам (с премиум-эмодзи) ----------

DEFAULT_BTN = {"product": "🖼 Открыть в галерее", "app": "🛍 Открыть галерею", "manager": "💬 Написать менеджеру"}


def _norm(t: str) -> str:
    t = (t or "").lower().replace("ё", "е")
    t = re.sub(r"№\s*", "№", t)
    t = re.sub(r"\bno\.?\s*(\d)", r"№\1", t)
    return re.sub(r"\s+", " ", t)


def guess_product(db: Session, text: str):
    """Какая картина в посте: самое длинное название товара, которое встречается в тексте; [POSTER] — постер."""
    from .models import ProductType
    t = _norm(text)
    if not t:
        return None
    poster_ids = {x.id for x in db.scalars(select(ProductType)) if (x.base or "canvas") == "poster"}
    want_poster = "poster" in t or "постер" in t
    best = None
    for p in db.scalars(select(Product).where(Product.is_active.is_(True))):
        title = _norm(p.title)
        m = re.search(re.escape(title) + r"(?!\d)", t)
        if not m:
            continue
        score = (len(title), (p.type_id in poster_ids) == want_poster)
        if not best or score > best[0]:
            best = (score, p)
    return best[1] if best else None


def search_products(db: Session, q: str, limit: int = 6) -> list:
    words = [w for w in _norm(q).replace("№", " ").split() if w]
    if not words:
        return []
    out = []
    for p in db.scalars(select(Product).where(Product.is_active.is_(True)).order_by(Product.title)):
        title = _norm(p.title).replace("№", " ")
        if all(w in title.split() or w in title for w in words):
            out.append(p)
    return out[:limit]


def post_link(chat: dict, message_id: int) -> str:
    if chat.get("username"):
        return f"https://t.me/{chat['username']}/{message_id}"
    cid = str(chat.get("id", ""))
    return f"https://t.me/c/{cid.removeprefix('-100')}/{message_id}"


async def attach_buttons(post: ChannelPost, settings: dict) -> dict:
    kb = await keyboard(post, settings) or {"inline_keyboard": []}
    return await tg.call("editMessageReplyMarkup", chat_id=post.chat_id, message_id=post.message_id, reply_markup=kb)
