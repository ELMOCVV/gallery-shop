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
    """Правка вышедшего поста: текст (подпись) и кнопки. Фото у вышедшего поста не меняем."""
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
