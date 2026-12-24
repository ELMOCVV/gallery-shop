import hashlib
from datetime import datetime
import os
import re
import time
from pathlib import Path
from urllib.parse import quote

from fastapi import Body, Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import analytics, images, posts, promocodes, storage, tg
from .auth import (clear_session_cookie, client_ip, current_admin, find_admin, rate_limit,
                   set_session_cookie)
from .config import BASE_DIR, BOT_TOKEN, DEV_LOGIN, MANAGER_USERNAME, PUBLIC_URL
from .db import Base, SessionLocal, engine, get_db
from .logic import (DEFAULT_SETTINGS, work_name, active_promos, categories, frames_list, get_settings, hit_ids, new_ids, order_counts,
                    product_dict, resolve_price, row, type_tree, sale_left_ms, sale_prices)
from .models import Admin, Category, ChannelPost, Frame, Option, OptionValue, Order, Product, ProductType, Promo, PromoCode, Setting
from .seed import seed

app = FastAPI(title="Gallery Shop")
STATIC = BASE_DIR / "static"
WEBHOOK_SECRET = hashlib.sha256(("wh" + BOT_TOKEN).encode()).hexdigest()[:32]
# версия сборки: подставляется в ссылки на app.js/app.css, чтобы Telegram не держал старые файлы
VERSION = (os.environ.get("RAILWAY_GIT_COMMIT_SHA") or str(int(time.time())))[:8]


@app.on_event("startup")
async def analytics_start():
    import asyncio
    app.state.an_task = asyncio.create_task(analytics.loop())
    app.state.posts_task = asyncio.create_task(posts.scheduler(SessionLocal, get_settings))


@app.on_event("shutdown")
def analytics_stop():
    analytics.flush()   # при перезапуске не теряем последние полминуты


@app.on_event("startup")
def startup():
    Base.metadata.create_all(engine)
    migrate()
    with SessionLocal() as db:
        seed(db)
    with SessionLocal() as db:
        use_real_frames(db)
    with SessionLocal() as db:
        make_bundle_promo(db)
    with SessionLocal() as db:
        hit_badges_to_pins(db)
    with SessionLocal() as db:
        add_no_frame(db)
    with SessionLocal() as db:
        frame_option_v2(db)
    with SessionLocal() as db:
        shop_texts_v2(db)
    with SessionLocal() as db:
        telegram_link_title(db)
    with SessionLocal() as db:
        seed_tags(db)
    with SessionLocal() as db:
        rewatermark_all(db)
    with SessionLocal() as db:
        categories_are_works(db)
    with SessionLocal() as db:
        number_frames(db)
    with SessionLocal() as db:
        version_texts_v2(db)
    with SessionLocal() as db:
        home_categories(db)
    with SessionLocal() as db:
        if not db.get(Setting, "migr_new3"):
            st = db.get(Setting, "new_days")
            if st and int(st.value or 0) == 30:
                st.value = 3
            db.add(Setting(key="migr_new3", value=True)); db.commit()
    with SessionLocal() as db:
        poster_white_frame(db)
    with SessionLocal() as db:
        poster_frames_v2(db)
    with SessionLocal() as db:
        # рамки-макапы хозяина (16.12): толщина как у золотой — при переключении картина не прыгает
        for key, asset, name, sl, col in [
            ("migr_frame_silver", "frame_silver.webp", "Рамка 5826-308", 164, "#cfccc4"),
            ("migr_frame_101_434", "frame_101-434.webp", "Рамка 101-434", 128, "#8a6a45"),
            ("migr_frame_3220_5135", "frame_3220-5135.webp", "Рамка 3220-5135", 123, "#e6e6e3"),
            ("migr_frame_4333_077_1", "frame_4333-077-1.webp", "Рамка 4333-077-1", 136, "#7d7b74"),
            ("migr_frame_4614_287", "frame_4614-287.webp", "Рамка 4614-287", 162, "#4a3524"),
            ("migr_frame_149_161", "frame_149-161.webp", "Рамка 149-161", 88, "#493e34"),
            ("migr_frame_1636_a189", "frame_1636-a189.webp", "Рамка 1636-a189", 150, "#3d3731"),
            ("migr_frame_1636_g232", "frame_1636-g232.webp", "Рамка 1636-g232", 151, "#7d5e36"),
            ("migr_frame_5826_33", "frame_5826-33.webp", "Рамка 5826-33", 133, "#543f2f"),
        ]:
            add_photo_frame(db, key, asset, name, slice_px=sl, width_cm=5.5, color=col)
    with SessionLocal() as db:
        frames_v3(db)


@app.on_event("startup")
async def webhook_refresh():
    """Бот должен получать и сообщения бизнес-аккаунта менеджера — обновляем подписку вебхука сам,
    без нажатия «Подключить бота». Ошибка сети запуск не ломает."""
    if PUBLIC_URL and BOT_TOKEN:
        try:
            r1 = await tg.call("setWebhook", url=f"{PUBLIC_URL}/bot/webhook/{WEBHOOK_SECRET}", secret_token=WEBHOOK_SECRET,
                               allowed_updates=ALLOWED_UPDATES)
            # кнопка «Витрина» внизу чата — сама, без захода в админку (например после смены бота)
            r2 = await tg.call("setChatMenuButton",
                               menu_button={"type": "web_app", "text": "Витрина", "web_app": {"url": f"{PUBLIC_URL}/app/?v={VERSION}"}})
            me = await tg.call("getMe")
            print("bot:", (me.get("result") or {}).get("username"), "webhook:", r1.get("ok"), "menu:", r2.get("ok"), flush=True)
        except Exception as e:
            print("webhook refresh failed", e)


def make_bundle_promo(db: Session):
    """Один раз: акция «1+1» из первой версии становится настоящей механикой 1+1=3."""
    if db.get(Setting, "migr_bundle3"):
        return
    if not db.scalars(select(Promo).where(Promo.kind == "bundle3")).first():
        pr = db.scalars(select(Promo).where(Promo.title.like("%1+1%"))).first()
        if pr:
            pr.kind, pr.title, pr.text, pr.link_type = "bundle3", "1+1=3", "Выберите две картины — третья в подарок", "none"
        else:
            db.add(Promo(kind="bundle3", title="1+1=3", text="Выберите две картины — третья в подарок", is_active=False))
    db.add(Setting(key="migr_bundle3", value=True))
    db.commit()


def add_no_frame(db: Session):
    """Один раз: у опции-рамки, которая появляется только при другом выборе (Багет у Премиума),
    добавляем первым вариант «Без рамки» и включаем его у товаров, где включены рамки."""
    if db.get(Setting, "migr_no_frame"):
        return
    for o in db.scalars(select(Option).where(Option.kind == "frame", Option.visible_if_value_id.is_not(None))):
        vals = db.scalars(select(OptionValue).where(OptionValue.option_id == o.id)).all()
        if any(v.frame_id is None for v in vals):
            continue
        nv = OptionValue(option_id=o.id, name="Без рамки", description="Холст на подрамнике без рамки.",
                         frame_id=None, price_delta=0, sort=min([v.sort or 0 for v in vals] + [0]) - 1)
        db.add(nv)
        db.flush()
        ids = {v.id for v in vals}
        for p in db.scalars(select(Product)):
            ev = list(p.enabled_values or [])
            if ids & set(ev) and nv.id not in ev:
                p.enabled_values = ev + [nv.id]
    db.add(Setting(key="migr_no_frame", value=True))
    db.commit()


FRAME_RENAME = {"Багет золото": "Рамка золото", "Багет дуб": "Рамка дуб", "Чёрная деревянная": "Рамка чёрная"}


def frame_option_v2(db: Session):
    """Один раз: «Багет» → «Рамка», варианты «Рамка золото/дуб/чёрная»; «Без рамки» убираем —
    Премиум всегда с рамкой, которую человек выбирает сам."""
    if db.get(Setting, "migr_frame_v2"):
        return
    removed = set()
    for o in db.scalars(select(Option).where(Option.kind == "frame", Option.visible_if_value_id.is_not(None))):
        if o.name.strip().lower() == "багет":
            o.name = "Рамка"
        for v in db.scalars(select(OptionValue).where(OptionValue.option_id == o.id)).all():
            if v.frame_id is None:
                removed.add(v.id)
                db.delete(v)
            else:
                v.name = FRAME_RENAME.get(v.name, v.name)
    for f in db.scalars(select(Frame)):
        f.name = FRAME_RENAME.get(f.name, f.name)
    for v in db.scalars(select(OptionValue)):
        if v.description:
            v.description = v.description.replace("без багетной рамки", "без рамки").replace("деревянная багетная рамка", "деревянная рамка")
    if removed:
        for p in db.scalars(select(Product)):
            ev = list(p.enabled_values or [])
            if removed & set(ev):
                p.enabled_values = [x for x in ev if x not in removed]
    db.add(Setting(key="migr_frame_v2", value=True))
    db.commit()


def shop_texts_v2(db: Session):
    """Один раз: «О нас» без текста про печать, ссылки на настоящий канал, TikTok и отзывы."""
    if db.get(Setting, "migr_texts_v2"):
        return
    for k in ("about", "links"):
        cur = db.get(Setting, k)
        if cur:
            cur.value = DEFAULT_SETTINGS[k]
        else:
            db.add(Setting(key=k, value=DEFAULT_SETTINGS[k]))
    db.add(Setting(key="migr_texts_v2", value=True))
    db.commit()


def telegram_link_title(db: Session):
    """Один раз: в «О нас» кнопка называется просто «Telegram», без «channel». Остальные ссылки не трогаем."""
    if db.get(Setting, "migr_tg_title"):
        return
    cur = db.get(Setting, "links")
    if cur and isinstance(cur.value, list):
        cur.value = [{**l, "title": "Telegram"} if (l.get("title") or "").strip().lower() == "telegram channel" else l for l in cur.value]
    db.add(Setting(key="migr_tg_title", value=True))
    db.commit()


SEED_TAGS = {
    "Sopranos №21": "Клан Сопрано, Сопрано, The Sopranos, Тони Сопрано, Tony Soprano, мафия, гангстеры",
    "Sopranos №22": "Клан Сопрано, Сопрано, The Sopranos, Тони Сопрано, Tony Soprano, доктор Мелфи, Dr. Melfi, психотерапевт",
    "Breaking Bad №4": "Во все тяжкие, Пуститися берега, Breaking Bad, Уолтер Уайт, Волтер Вайт, Walter White, Хайзенберг, Heisenberg",
    "American Psycho №4": "Американский психопат, Американський психопат, American Psycho, Патрик Бейтман, Patrick Bateman, Кристиан Бейл, Christian Bale",
    "The Wolf of Wall Street №2": "Волк с Уолл-стрит, Вовк з Волл-стріт, The Wolf of Wall Street, Джордан Белфорт, Jordan Belfort, Ди Каприо, DiCaprio, Lamborghini",
}


def seed_tags(db: Session):
    """Один раз: теги для поиска у первых настоящих картин (дальше — поле «Теги» в админке)."""
    if db.get(Setting, "migr_tags_v1"):
        return
    for p in db.scalars(select(Product)):
        if not (p.tags or "").strip() and p.title in SEED_TAGS:
            p.tags = SEED_TAGS[p.title]
    db.add(Setting(key="migr_tags_v1", value=True))
    db.commit()


def rewatermark_all(db: Session):
    """Один раз: уже загруженным картинам — большая версия и превью с водяным знаком из чистого исходника."""
    if db.get(Setting, "migr_watermark_v1"):
        return
    for p in db.scalars(select(Product)):
        if not p.image_key:
            continue
        try:
            new = images.rewatermark(p.image_key)
        except Exception as e:   # битый файл не должен ронять запуск
            print("watermark failed", p.id, e)
            continue
        if not new:
            continue
        old = {p.large_key, p.thumb_key} - {p.image_key, None}
        p.large_key, p.thumb_key = new["large_key"], new["thumb_key"]
        db.commit()
        for k in old:
            storage.delete(k)
    db.add(Setting(key="migr_watermark_v1", value=True))
    db.commit()


def work_category(db: Session, title: str) -> int | None:
    """Категория-фильм по названию картины; нет такой — создаём (последней, квадратной плиткой)."""
    name = work_name(title)
    if not name:
        return None
    for c in db.scalars(select(Category)):
        if c.name.strip().lower() == name.lower():
            return c.id
    from sqlalchemy import func
    c = Category(name=name, tile="sq", sort=(db.scalar(select(func.max(Category.sort))) or 0) + 1)
    db.add(c)
    db.flush()
    return c.id


VERSION_TEXTS = {
    "стандарт": "Печать на холсте с защитным лаковым покрытием, натянутом на деревянный подрамник. На обратной стороне предусмотрено надёжное крепление для подвеса. Поставляется без багетной рамки.",
    "премиум": "Печать на хлопковом холсте с защитным лаковым покрытием. Идёт с багетной рамкой из дерева, рамки окрашены методом FOIL под высоким давлением. Повышенная детализация изображения, улучшенная чёткость пикселей и более насыщенная, яркая цветопередача. Оснащена надёжным металлическим креплением для подвеса.",
}


def version_texts_v2(db: Session):
    """Один раз (v3 — тексты заказчика от 14 декабря): стандартные описания Стандарта и Премиума.
    Дальше тексты правятся в админке (Типы и опции)."""
    if db.get(Setting, "migr_version_texts_v3"):
        return
    # фильтр в Python: SQLite не умеет без учёта регистра для кириллицы
    for o in [o for o in db.scalars(select(Option)) if o.name.strip().lower().startswith("верси")]:
        for v in db.scalars(select(OptionValue).where(OptionValue.option_id == o.id)):
            t = VERSION_TEXTS.get(v.name.strip().lower())
            if t:
                v.description = t
    db.add(Setting(key="migr_version_texts_v3", value=True))
    db.commit()


def home_categories(db: Session):
    """Один раз: на главной — первые четыре категории по порядку, остальные уходят в «Другое».
    Дальше хозяин сам отмечает в админке, какие плитки показывать."""
    if db.get(Setting, "migr_home_cats"):
        return
    cats = db.scalars(select(Category).where(Category.parent_id.is_(None)).order_by(Category.sort, Category.id)).all()
    for i, c in enumerate(cats):
        c.on_home = i < 4
    db.add(Setting(key="migr_home_cats", value=True))
    db.commit()


def poster_white_frame(db: Session):
    """Один раз: белая рамка постера — копия чёрной (та же картинка рамки, те же размеры), перекрашенная в белый.
    Вариант «Белая» у постеров смотрит на неё и включается у всех постеров."""
    if db.get(Setting, "migr_poster_white"):
        return
    types = {t.id: t for t in db.scalars(select(ProductType))}
    poster_ids = [t.id for t in types.values() if (t.base or "") == "poster"]
    fopt = db.scalars(select(Option).where(Option.type_id.in_(poster_ids), Option.kind == "frame")).first() if poster_ids else None
    vals = db.scalars(select(OptionValue).where(OptionValue.option_id == fopt.id)).all() if fopt else []
    black_v = next((v for v in vals if v.frame_id and "чёрн" in v.name.lower()), None)
    white_v = next((v for v in vals if "бел" in v.name.lower()), None)
    black = db.get(Frame, black_v.frame_id) if black_v else None
    if not (black and white_v):
        db.add(Setting(key="migr_poster_white", value=True)); db.commit()
        return
    key = None
    if black.kind == "photo" and black.texture_key:
        got = storage.get(black.texture_key)
        if got:
            key = images.recolor_frame_white(got[0])
    from sqlalchemy import func
    num = (db.scalar(select(func.max(Frame.number))) or 0) + 1
    white = Frame(name="Рамка белая", kind=black.kind if key else "color", slice_px=black.slice_px, color="#eeebe5",
                  texture_key=key, width_cm=black.width_cm, mat_cm=black.mat_cm, glass=black.glass, number=num,
                  sort=(db.scalar(select(func.max(Frame.sort))) or 0) + 1)
    db.add(white); db.flush()
    white_v.frame_id = white.id
    for p in db.scalars(select(Product).where(Product.type_id.in_(poster_ids))):
        ev = list(p.enabled_values or [])
        if black_v.id in ev and white_v.id not in ev:
            p.enabled_values = ev + [white_v.id]
    db.add(Setting(key="migr_poster_white", value=True))
    db.commit()


def poster_frames_v2(db: Session):
    """Один раз: белая рамка постера — настоящее фото белой рамки от хозяина (вместо перекрашенной чёрной);
    у постеров снова выбор «Чёрная / Белая», по умолчанию чёрная."""
    if db.get(Setting, "migr_poster_frames_v2"):
        return
    poster_ids = [t.id for t in db.scalars(select(ProductType)) if (t.base or "") == "poster"]
    fopt = db.scalars(select(Option).where(Option.type_id.in_(poster_ids), Option.kind == "frame")).first() if poster_ids else None
    vals = db.scalars(select(OptionValue).where(OptionValue.option_id == fopt.id).order_by(OptionValue.sort, OptionValue.id)).all() if fopt else []
    black_v = next((v for v in vals if "чёрн" in v.name.lower()), None)
    white_v = next((v for v in vals if "бел" in v.name.lower()), None)
    if black_v and white_v:
        white = db.get(Frame, white_v.frame_id) if white_v.frame_id else None
        src = BASE_DIR / "app" / "assets" / "frame_white_poster.webp"
        if white and src.exists():
            white.texture_key = storage.put(f"frames/{os.urandom(8).hex()}.webp", src.read_bytes())
            white.kind = "photo"; white.slice_px = 37
        black_v.sort, white_v.sort = 0, 1
        for p in db.scalars(select(Product).where(Product.type_id.in_(poster_ids))):
            ev = [v for v in (p.enabled_values or []) if v not in (black_v.id, white_v.id)]
            p.enabled_values = ev + [black_v.id, white_v.id]
    db.add(Setting(key="migr_poster_frames_v2", value=True))
    db.commit()


def add_photo_frame(db: Session, key: str, asset: str, name: str, slice_px: int, width_cm: float, color: str):
    """Один раз: новая рамка-фото для картин (Премиум). Появляется в выборе у всех картин, где есть Премиум."""
    if db.get(Setting, key):
        return
    src = BASE_DIR / "app" / "assets" / asset
    canvas_ids = [t.id for t in db.scalars(select(ProductType)) if (t.base or "canvas") != "poster"]
    fopt = db.scalars(select(Option).where(Option.type_id.in_(canvas_ids), Option.kind == "frame")).first() if canvas_ids else None
    if fopt and src.exists():
        from sqlalchemy import func
        frame = Frame(name=name, kind="photo", slice_px=slice_px, color=color, width_cm=width_cm, mat_cm=0, glass=False,
                      code=asset.removeprefix("frame_").rsplit(".", 1)[0].replace("silver", "5826-308"),
                      texture_key=storage.put(f"frames/{os.urandom(8).hex()}.webp", src.read_bytes()),
                      number=(db.scalar(select(func.max(Frame.number))) or 0) + 1,
                      sort=(db.scalar(select(func.max(Frame.sort))) or 0) + 1)
        db.add(frame); db.flush()
        old = db.scalars(select(OptionValue).where(OptionValue.option_id == fopt.id)).all()
        val = OptionValue(option_id=fopt.id, name=name, frame_id=frame.id, sort=max([v.sort or 0 for v in old] + [0]) + 1)
        db.add(val); db.flush()
        olds = {v.id for v in old}
        for p in db.scalars(select(Product).where(Product.type_id == fopt.type_id)):
            ev = list(p.enabled_values or [])
            if any(v in olds for v in ev) and val.id not in ev:   # у картины есть выбор рамки (Премиум) — добавляем новую
                p.enabled_values = ev + [val.id]
    db.add(Setting(key=key, value=True))
    db.commit()
    if db.get(Setting, "migr_frames_v3"):
        renumber_canvas_frames(db)


def canvas_frame_option(db: Session):
    canvas_ids = [t.id for t in db.scalars(select(ProductType)) if (t.base or "canvas") != "poster"]
    return db.scalars(select(Option).where(Option.type_id.in_(canvas_ids), Option.kind == "frame")).first() if canvas_ids else None


def renumber_canvas_frames(db: Session):
    """Рамки картин называются по месту в списке: «Рамка 1», «Рамка 2»… — как их расставили в админке.
    Скрытые — в конце, без номера. Код поставщика (101-434) остаётся в рамке и пишется в заказе."""
    fopt = canvas_frame_option(db)
    if not fopt:
        return
    vals = [v for v in db.scalars(select(OptionValue).where(OptionValue.option_id == fopt.id)) if v.frame_id]
    frames = {f.id: f for f in db.scalars(select(Frame).where(Frame.id.in_([v.frame_id for v in vals])))}
    vals.sort(key=lambda v: (not (frames.get(v.frame_id) and frames[v.frame_id].is_active), v.sort or 0, v.id))
    n = 0
    for i, v in enumerate(vals):
        f = frames.get(v.frame_id)
        if not f:
            continue
        if f.is_active:
            n += 1
            f.number, f.name, v.name, v.sort = n, f"Рамка {n}", f"Рамка {n}", n
        else:
            f.number, v.sort = None, 1000 + i
            f.name = v.name = f"Рамка {f.code}" if f.code else f.name
    db.commit()


def frames_v3(db: Session):
    """Один раз (16.12): у картин остаются только рамки с кодом поставщика; золото, дуб и чёрная убираются.
    Дальше рамки нумеруются по порядку в админке."""
    if db.get(Setting, "migr_frames_v3"):
        return
    fopt = canvas_frame_option(db)
    if fopt:
        vals = [v for v in db.scalars(select(OptionValue).where(OptionValue.option_id == fopt.id)) if v.frame_id]
        gone = []
        for v in vals:
            f = db.get(Frame, v.frame_id)
            m = re.match(r"^(?:рамка|багет)\s+(\d[\w-]*)$", (f.name if f else "").strip(), re.I)
            if f and m:
                f.code = f.code or m.group(1)
            else:
                gone.append(v)
        gone_ids = {v.id for v in gone}
        for p in db.scalars(select(Product)):
            ev = list(p.enabled_values or [])
            if any(x in gone_ids for x in ev):
                p.enabled_values = [x for x in ev if x not in gone_ids]
        for v in gone:
            fid = v.frame_id
            db.delete(v); db.flush()
            if fid and not db.scalars(select(OptionValue).where(OptionValue.frame_id == fid)).first():
                f = db.get(Frame, fid)
                if f:
                    db.delete(f)
    db.add(Setting(key="migr_frames_v3", value=True))
    db.commit()
    renumber_canvas_frames(db)


def number_frames(db: Session):
    """Один раз: рамкам — номера по порядку (1, 2, 3…), в заказе пишется «Рамка 3»."""
    if db.get(Setting, "migr_frame_numbers"):
        return
    for i, f in enumerate(db.scalars(select(Frame).order_by(Frame.sort, Frame.id)), 1):
        if not f.number:
            f.number = i
    db.add(Setting(key="migr_frame_numbers", value=True))
    db.commit()


def categories_are_works(db: Session):
    """Один раз: категории — это фильмы и сериалы. Картины раскладываем по названию
    («Sopranos №21» → «Sopranos»), жанровые категории, оставшиеся пустыми, убираем."""
    if db.get(Setting, "migr_cat_works"):
        return
    made = []
    for p in db.scalars(select(Product).order_by(Product.sort, Product.id.desc())):
        cid = work_category(db, p.title)
        if cid:
            p.category_id = cid
            if cid not in made:
                made.append(cid)
    db.flush()
    used = {p.category_id for p in db.scalars(select(Product))}
    for c in db.scalars(select(Category)).all():
        if c.id not in used and c.id not in made:
            db.delete(c)
    # раскладка как была: первая — высокая, дальше квадраты, одиночная в конце — во всю ширину
    for i, cid in enumerate(made):
        c = db.get(Category, cid)
        c.parent_id, c.sort = None, i
        c.tile = "tall" if i == 0 and len(made) >= 3 else "sq"
    rest = len(made) - (3 if len(made) >= 3 else 0)
    if made and rest % 2 == 1:
        db.get(Category, made[-1]).tile = "wide"
    db.add(Setting(key="migr_cat_works", value=True))
    db.commit()


def hit_badges_to_pins(db: Session):
    """Один раз: ручная метка «Хит» → «закреплён в хитах» (метка теперь ставится сама по заказам)."""
    if not db.get(Setting, "migr_hit_badges"):
        for p in db.scalars(select(Product)):
            if "Хит" in (p.badges or []):
                p.badges = [b for b in p.badges if b != "Хит"]
                p.hit = "pin"
        db.add(Setting(key="migr_hit_badges", value=True))
        db.commit()


def migrate():
    """Добавляет новые колонки в уже существующую базу (create_all этого не делает)."""
    from sqlalchemy import inspect, text
    new_cols = {"products": {"crop_x": "FLOAT DEFAULT 0.5", "crop_y": "FLOAT DEFAULT 0.5", "hit": "VARCHAR(10) DEFAULT 'auto'",
                             "tags": "TEXT DEFAULT ''", "pref_values": "JSON"},
        "channel_posts": {"previews": "JSON", "wait_chat": "VARCHAR(32) DEFAULT ''", "attached": "BOOLEAN DEFAULT FALSE"},
                "admins": {"token_version": "INTEGER DEFAULT 0"},
                "frames": {"slice_px": "INTEGER", "number": "INTEGER", "code": "VARCHAR(40) DEFAULT ''",
                           "is_active": "BOOLEAN DEFAULT TRUE"},
                "categories": {"cover_key": "VARCHAR(300)", "tile": "VARCHAR(8) DEFAULT 'sq'", "cover_product_id": "INTEGER",
                               "cover_x": "FLOAT DEFAULT 0.5", "cover_y": "FLOAT DEFAULT 0.5", "cover_zoom": "FLOAT DEFAULT 1",
                               "on_home": "BOOLEAN DEFAULT FALSE"},
                "promos": {"kind": "VARCHAR(20) DEFAULT 'banner'", "pic1_id": "INTEGER", "pic2_id": "INTEGER"},
                "orders": {"items": "JSON", "status": "VARCHAR(12) DEFAULT 'new'", "status_at": "TIMESTAMP", "note": "TEXT DEFAULT ''",
                           "promo_code": "VARCHAR(40) DEFAULT ''", "discount": "INTEGER DEFAULT 0",
                           "is_test": "BOOLEAN DEFAULT FALSE"}}
    insp = inspect(engine)
    with engine.begin() as conn:
        for table, cols in new_cols.items():
            have = {c["name"] for c in insp.get_columns(table)}
            for name, ddl in cols.items():
                if name not in have:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))


REAL_FRAMES = [
    # (флаг, файл в static/frames, ключи рамок, которые заменяем, ширина в см или None = посчитать).
    # Старые записи остаются: если файла нет, просто ставится флаг.
    ("migr_real_black_frame", "black_poster.png", ("test_black_wood.jpg",), None),
    ("migr_real_gold_baguette", "baguette_gold.png", ("test_gold.jpg",), 5.4),
    ("migr_real_gold_baguette_v2", "baguette_gold.png", ("test_gold.jpg", "baguette_gold_real.png"), 5.6),
    ("migr_real_gold_baguette_v3", "baguette_gold.png", ("test_gold.jpg", "baguette_gold_real.png", "baguette_gold_v2.png"), 5.5),
    # WebP: в 5 раз легче, качество то же. Чёрная рамка из PSD друга
    ("migr_black_webp", "black_poster.webp", ("test_black_wood.jpg", "black_poster_real.png"), None),
    # v4: золотой багет с хромакея — чистые края, без зелени
    ("migr_real_gold_baguette_v4", "baguette_gold.webp",
     ("test_gold.jpg", "baguette_gold_real.png", "baguette_gold_v2.png", "baguette_gold_v3.png"), 5.5),
    # v5: сгенерирована сразу с настоящей прозрачностью — самая чёткая
    ("migr_real_gold_baguette_v5", "baguette_gold_v5.webp",
     ("test_gold.jpg", "baguette_gold_real.png", "baguette_gold_v2.png", "baguette_gold_v3.png", "baguette_gold_v4.webp"), 5.5),
]


def use_real_frames(db: Session):
    """Один раз на каждую рамку: тестовую нарисованную заменяем настоящей (фото рамки друга)."""
    from PIL import Image
    for flag, fname, old_key, width_cm in REAL_FRAMES:
        if db.get(Setting, flag):
            continue
        path = STATIC / "frames" / fname
        if path.exists():
            img = Image.open(path)
            suffix = flag.rsplit("_", 1)[-1]
            suffix = suffix if (suffix.startswith("v") and suffix[1:].isdigit()) or suffix == "webp" else "real"
            stem, ext = fname.rsplit(".", 1)
            key = storage.put(f"frames/{stem}_{suffix}.{ext}", path.read_bytes())
            border = images.frame_border(img)
            if width_cm is None:
                width_cm = round(border / ((img.width - 2 * border) / 50.0), 1)
            old_keys = tuple(old_key)
            for f in db.scalars(select(Frame)):
                if (f.texture_key or "").endswith(old_keys):
                    f.kind, f.texture_key, f.slice_px, f.width_cm, f.glass = "photo", key, border, width_cm, False
        db.add(Setting(key=flag, value=True))
        db.commit()


# ---------------- заголовки безопасности ----------------

@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    h = resp.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https":
        h.setdefault("Strict-Transport-Security", "max-age=31536000")
    path = request.url.path
    if path.startswith(("/app", "/shared")):
        h["Cache-Control"] = "no-cache"   # можно хранить, но перед показом сверяться с сервером
    if path.startswith("/api/admin") or path.startswith("/admin"):
        h["Cache-Control"] = "no-store"
        # чужой сайт не может встроить админку в свою страницу (кликджекинг); Telegram Web — может
        h["Content-Security-Policy"] = ("frame-ancestors 'self' https://web.telegram.org "
                                        "https://*.telegram.org https://telegram.org")
    return resp


# ---------------- страницы ----------------

@app.get("/")
def root():
    return RedirectResponse("/app/")


def _page(name: str) -> Response:
    """index.html с версией в ссылках на свои файлы: после обновления телефон берёт свежие."""
    html = (STATIC / name / "index.html").read_text(encoding="utf-8")
    html = re.sub(r'((?:src|href)="(?:/shared/)?[\w.-]+\.(?:js|css))"', rf'\1?v={VERSION}"', html)
    return Response(html, media_type="text/html; charset=utf-8")


@app.get("/app/")
def app_page():
    return _page("app")


@app.get("/admin/")
def admin_page():
    return _page("admin")


for name in ("app", "admin", "shared"):
    app.mount(f"/{name}", StaticFiles(directory=STATIC / name, html=True), name=name)


@app.get("/media/{key:path}")
def media(key: str):
    # чистые исходники картин (…/orig.jpg) лежат рядом с витринными — наружу их не отдаём никому:
    # на витрину и в админку идёт только версия с водяным знаком
    if key.rsplit("/", 1)[-1].lower().startswith("orig."):
        raise HTTPException(404)
    got = storage.get(key)
    if not got:
        raise HTTPException(404)
    data, ctype = got
    return Response(data, media_type=ctype, headers={"Cache-Control": "public, max-age=31536000, immutable"})


# ---------------- витрина ----------------

def no_track_list(db: Session) -> list[str]:
    st = db.get(Setting, "no_track")
    raw = st.value if st and isinstance(st.value, str) else ""
    return [x.strip().lstrip("@").lower() for x in re.split(r"[\s,;]+", raw) if x.strip().lstrip("@")]


def is_staff(db: Session, user: dict | None) -> bool:
    """Свои (админы и люди из списка «не считать»): их действия не идут в аналитику,
    их заказы — тестовые: не уходят в бота и не влияют на бестселлеры."""
    if not user or not user.get("id"):
        return False
    if find_admin(db, user):
        return True
    names = no_track_list(db)
    return str(user["id"]) in names or (user.get("username") or "").lower() in names


def manager_username(settings: dict) -> str:
    return (settings.get("manager") or MANAGER_USERNAME).lstrip("@")


@app.get("/api/catalog")
def catalog(db: Session = Depends(get_db)):
    types = type_tree(db, public=True)
    tmap = {t["id"]: t for t in types}
    products = db.scalars(select(Product).where(Product.is_active.is_(True)).order_by(Product.sort, Product.id.desc())).all()
    full = get_settings(db)
    settings = {k: v for k, v in full.items() if k in DEFAULT_SETTINGS or k in ("avatar_url", "custom")}
    settings["manager"] = manager_username(full)
    if full.get("auto_sort", True):
        # умный порядок: новинки сверху (свежие первыми), дальше — что людям интереснее (пересчёт раз в сутки);
        # при равенстве — ручной порядок из админки
        fresh = {pid: i for i, pid in enumerate(new_ids(full, products))}
        pop = analytics.popularity(db)
        products = sorted(products, key=lambda p: (0, fresh[p.id]) if p.id in fresh else (1, -round(pop.get(p.id, 0.0), 3), p.sort, -p.id))
    sale = full.get("sale")
    pub = []
    for p in products:
        d = product_dict(p, tmap)
        if on_sale := sale_prices(sale, p, tmap.get(p.type_id)):
            d["sale"] = on_sale
        d.pop("hit", None)             # как отмечены хиты — дело админки
        d.pop("image_key", None)       # ключ чистого исходника наружу не отдаём
        d.pop("photo_keys", None)
        pub.append(d)
    return {
        "settings": settings,
        "categories": categories(db),
        "types": types,
        "frames": frames_list(db, public=True),
        "products": pub,
        "promos": active_promos(db),
        "sale": {"left": sale_left_ms(sale), "pics": sale.get("pics") or []} if any("sale" in d for d in pub) else None,   # сколько мс осталось: часы телефона могут врать
        "hits": hit_ids(db, full, products),   # только порядок, без количества заказов
        "new": new_ids(settings, products),
    }


@app.post("/api/me")
def me(request: Request, payload: dict = Body(...), db: Session = Depends(get_db)):
    """Показывать ли кнопку админки и считать ли этого человека в аналитике. Сама кнопка ничего не открывает:
    каждый запрос админки сервер проверяет заново по подписи Telegram."""
    user = tg.verify_init_data(payload.get("init_data", ""))
    is_admin = bool(user and find_admin(db, user))
    staff = is_admin or is_staff(db, user)
    if not user:   # витрина открыта в браузере на компьютере, где вошли в админку (только чтение — без проверки CSRF)
        from .auth import COOKIE, read_session
        data = read_session(request.cookies.get(COOKIE, ""))
        a = db.get(Admin, data["a"]) if data else None
        staff = bool(a and (a.token_version or 0) == data.get("v"))
    return {"is_admin": is_admin, "no_track": staff}


@app.post("/api/ev")
async def an_events(request: Request, payload: dict = Body(...)):
    """Аналитика: пачка действий с телефона. Сразу отвечаем, в базу пишет фон раз в 30 с."""
    rate_limit(f"ev:{client_ip(request)}", 1200, 600)   # у мобильных операторов один IP на многих
    return {"ok": analytics.accept(payload)}


@app.get("/api/admin/analytics")
def admin_analytics(days: int = 7, db: Session = Depends(get_db), admin: Admin = Depends(current_admin)):
    return analytics.report(db, days)


MAX_ITEMS = 20


@app.post("/api/promo-check")
def promo_check(request: Request, payload: dict = Body(...), db: Session = Depends(get_db)):
    """Корзина: подходит ли промокод. Перебирать коды не даём — не больше 15 попыток за 10 минут."""
    rate_limit(f"promo-ip:{client_ip(request)}", 15, 600)
    c = promocodes.find(db, payload.get("code"))
    return promocodes.public(c, get_settings(db).get("currency", "грн"))


def _price_item(db: Session, types: list, raw: dict):
    """Проверяет одну позицию заказа и считает цену на сервере (клиенту не верим)."""
    try:
        product = db.get(Product, int(raw.get("product_id", 0)))
    except (TypeError, ValueError):
        raise HTTPException(400, "Неверный товар")
    if not product or not product.is_active:
        raise HTTPException(404, "Товар не найден")
    ptype = next((t for t in types if t["id"] == product.type_id), None)
    if not ptype:
        raise HTTPException(400, "У товара не задан тип")
    try:
        selection = {int(k): int(v) for k, v in (raw.get("selection") or {}).items()}
    except (TypeError, ValueError, AttributeError):
        raise HTTPException(400, "Неверный вариант")
    price, chosen, err = resolve_price(product, ptype, selection)
    if err:
        raise HTTPException(400, f"{product.title}: {err}")
    was = None
    if not raw.get("gift"):   # подарок по акции 1+1=3 и так бесплатный; оплачиваемые картины акции — со скидкой
        st = db.get(Setting, "sale")
        now, _, _ = resolve_price(product, ptype, selection, sale_prices(st.value if st else None, product, ptype))
        if now and now < price:
            was, price = price, now
    return {"product_id": product.id, "title": product.title, "type": ptype["name"], "price": price, "was": was,
            "poster": ptype.get("base") == "poster",
            "options": [[o["name"], v["name"]] for o, v in chosen],
            # для сообщения менеджеру: размер он знает по картине, рамка — по номеру
            "short": _short_opts(db, chosen),
            "promo": bool(raw.get("promo")), "gift": bool(raw.get("gift"))}


# «Ваша картина»: размеры и цены по умолчанию; админ может переопределить настройкой custom
CUSTOM_DEF = {"sizes": {"h": {"std": [70, 50], "prem": [80, 60]}, "v": {"std": [55, 65], "prem": [65, 75]}},
              "prices": {"std": 1500, "prem": 3000}, "style": 300}
CUSTOM_STYLE = {"asis": "Без изменений", "art": "Кастом"}


def _frame_short(name: str) -> str:
    t = re.sub(r"\s+", " ", re.sub(r"деревянн\S*", "", re.sub(r"багет|рамка", "", name or "", flags=re.I), flags=re.I)).strip() or (name or "")
    return t[:1].upper() + t[1:]


def _price_custom(db: Session, types: list, raw: dict):
    """«Ваша картина»: параметры проверяем и цену считаем на сервере. Свой размер — цена None (индивидуальный расчёт)."""
    c = raw.get("custom") if isinstance(raw.get("custom"), dict) else {}
    cfg = {**CUSTOM_DEF, **(get_settings(db).get("custom") or {})}
    orient, ver, style = c.get("orient"), c.get("ver"), c.get("style")
    if orient not in ("h", "v") or ver not in ("std", "prem") or style not in CUSTOM_STYLE:
        raise HTTPException(400, "Ваша картина: неверные параметры")
    own = bool(c.get("own"))
    if own:
        try:
            w, h = int(c.get("w")), int(c.get("h"))
        except (TypeError, ValueError):
            raise HTTPException(400, "Ваша картина: неверный размер")
        if not (20 <= w <= 200 and 20 <= h <= 200):
            raise HTTPException(400, "Ваша картина: каждая сторона — от 20 до 200 см")
    else:
        w, h = cfg["sizes"][orient][ver]
    frame = None
    if ver == "prem":
        try:
            frame = db.get(Frame, int(c.get("frame") or 0))
        except (TypeError, ValueError):
            frame = None
        if not frame or frame.is_active is False:
            raise HTTPException(400, "Ваша картина: выберите рамку")
    price = None if own else int(cfg["prices"][ver]) + (int(cfg["style"]) if style == "art" else 0)
    ver_name = "Премиум" if ver == "prem" else "Стандарт"
    t = next((t for t in types if t.get("base") != "poster" and any(o.get("kind") == "size" for o in t["options"])), None)
    vo = t and next((o for o in t["options"] if re.search("верси", o["name"], re.I)), None)
    vv = vo and next((v for v in vo["values"] if bool(re.search("прем", v["name"], re.I)) == (ver == "prem")), None)
    if vv:
        ver_name = vv["name"]
    names = [ver_name] + ([_frame_label(frame, frame.name)] if frame else []) \
        + [f"{w}×{h} см" + (" (свой размер)" if own else ""), CUSTOM_STYLE[style]]
    if own and (raw.get("promo") or raw.get("gift")):
        raise HTTPException(400, "Картина своего размера не участвует в акции")
    return {"product_id": None, "custom": True, "title": "Ваша картина", "type": "Холст", "price": price or 0, "ask": own,
            "options": [], "short": names, "params": {"orient": orient, "ver": ver, "own": own, "w": w, "h": h, "style": style,
                                                      "frame": frame.id if frame else None},
            "promo": bool(raw.get("promo")), "gift": bool(raw.get("gift"))}


def _frame_label(fr, fallback: str) -> str:
    """Рамка в заказе: номер, как на витрине, и код поставщика — по нему рамку и заказывают."""
    if fr and fr.code:
        return f"Рамка {fr.number or ''} (код {fr.code})".replace("  ", " ")
    return (fr.name if fr else None) or fallback


def _short_opts(db: Session, chosen: list) -> list[str]:
    out = []
    for o, v in chosen:
        if o.get("kind") == "size":
            continue
        if o.get("kind") == "frame" and v.get("frame_id"):
            out.append(_frame_label(db.get(Frame, v["frame_id"]), v["name"]))
        else:
            out.append(v["name"])
    return out


def _check_bundle(db: Session, items: list):
    """Акция 1+1=3: каждая третья картина в подарок (без ограничения по количеству)."""
    group = [i for i in items if i["promo"]]
    if not group:
        if any(i["gift"] for i in items):
            raise HTTPException(400, "Подарок возможен только по акции")
        return None
    promo = next((p for p in active_promos(db) if p.get("kind") == "bundle3"), None)
    if not promo:
        raise HTTPException(400, "Акция 1+1=3 сейчас не действует")
    if any(i.get("poster") for i in group):
        raise HTTPException(400, "Для участия в акции принимаются только картины — постеры в ней не участвуют")
    # каждая третья — в подарок: подарков не больше трети набора; подарок — Стандарт до gift_max,
    # и на каждый подарок — две оплачиваемые не дешевле его
    paid = [i for i in group if not i["gift"]]
    gifts = [i for i in group if i["gift"]]
    if not gifts or len(gifts) > len(group) // 3:
        raise HTTPException(400, "По акции каждая третья картина — в подарок: на каждый подарок нужно две оплачиваемые")
    gift_max = int(get_settings(db).get("gift_max") or 1500)
    for g in gifts:
        if g["price"] > gift_max or g.get("ask") or any(re.search("прем", str(v), re.I) for _, v in g.get("options") or []) \
                or any(re.search("прем", str(x), re.I) for x in (g.get("short") or [])):
            raise HTTPException(400, f"Подарок — картина в версии Стандарт до {gift_max} грн")
    for j, g in enumerate(sorted(gifts, key=lambda x: -x["price"])):
        if sum(1 for i in paid if (i.get("was") or i["price"]) >= g["price"]) < 2 * (j + 1):   # сравниваем обычные цены, без скидки
            raise HTTPException(400, "Подарок не может быть дороже оплачиваемых картин")
    return promo


@app.post("/api/orders")
async def create_order(request: Request, payload: dict = Body(...), db: Session = Depends(get_db)):
    # заказ только из Telegram: подпись подтверждает, что это настоящий пользователь
    user = tg.verify_init_data(payload.get("init_data", ""))
    if not user or not user.get("id"):
        raise HTTPException(403, "Откройте витрину в Telegram, чтобы оформить заказ")
    rate_limit(f"order:{user['id']}", 5, 600)          # не больше 5 заказов за 10 минут с аккаунта
    rate_limit(f"order-ip:{client_ip(request)}", 20, 600)

    raw_items = payload.get("items")
    if raw_items is None and payload.get("product_id"):          # старый формат: одна картина
        raw_items = [{"product_id": payload.get("product_id"), "selection": payload.get("selection")}]
    if not isinstance(raw_items, list) or not raw_items:
        raise HTTPException(400, "Заказ пуст")
    if len(raw_items) > MAX_ITEMS:
        raise HTTPException(400, "Слишком много позиций")
    types = type_tree(db, public=True)
    items = [(_price_custom if isinstance(r, dict) and r.get("custom") else _price_item)(db, types, r if isinstance(r, dict) else {})
             for r in raw_items]
    promo = _check_bundle(db, items)

    settings = get_settings(db)
    cur = settings.get("currency", "грн")
    lines = []
    for n, it in enumerate(items, 1):
        # «1. Sopranos №21 — Премиум, Рамка 3 — 3000 грн»: без артикула и размера; тип — только если это не холст
        parts = ([it["type"]] if not it["type"].lower().startswith("холст") else []) + it["short"]
        price = "подарок по акции" if it["gift"] else "индивидуальный расчёт" if it.get("ask") else f"{it['price']} {cur}" + (f" (скидка, было {it['was']} {cur})" if it.get("was") else "")
        lines.append(f"{n}. {it['title']}{' — ' + ', '.join(parts) if parts else ''} — {price}")
    total = sum(i["price"] for i in items if not i["gift"])
    if promo:
        lines.append(f"\nАкция «{promo['title']}»: подарок −{sum(i['price'] for i in items if i['gift'])} {cur}")
    # промокод: не вместе с акцией 1+1=3
    code, disc = None, 0
    if promocodes.norm(payload.get("promo_code")):
        if promo:
            raise HTTPException(400, "Промокод не суммируется с акцией 1+1=3")
        rate_limit(f"promo-ip:{client_ip(request)}", 15, 600)
        code = promocodes.find(db, payload.get("promo_code"), lock=True)
        base = sum(i["price"] for i in items if not i.get("was"))   # на картины со скидкой промокод не действует
        if not base:
            raise HTTPException(400, "Промокод не действует на картины со скидкой")
        disc = promocodes.discount(code, base)
        lines.append(f"\nПромокод {code.code}{' (' + promocodes.label(code, cur) + ')' if code.kind == 'percent' else ''}: −{disc} {cur}")
        total -= disc
    ask = any(i.get("ask") for i in items)
    lines.append(f"Итого: {total} {cur} + индивидуальный расчёт" if ask and total else "Итого: индивидуальный расчёт" if ask else f"Итого: {total} {cur}")
    order_text = "\n".join(lines)

    # бизнес-режим подключён — бот видит переписку менеджера: заказ ждёт, пока покупатель
    # правда отправит сообщение; иначе — сразу новый, как раньше
    test = is_staff(db, user)          # свои: заказ тестовый — в бота не уходит, в бестселлеры не считается
    wait_msg = business_on(db) and not test
    order = Order(product_id=next((i["product_id"] for i in items if i["product_id"]), None), items=items, customer=user, text=order_text, price=total,
                  status="draft" if wait_msg else "pending" if not test else "new", status_at=datetime.utcnow(),
                  promo_code=code.code if code else "", discount=disc, is_test=test)
    db.add(order)
    if code:
        db.flush()
        promocodes.use(code, order.id, user)
    db.commit()
    if not wait_msg and not test:
        await notify_order(db, order)

    manager = manager_username(settings)
    # покупателю — без кодов поставщика: они только в админке и в боте
    message = f"Здравствуйте! Хочу заказать:\n\n{re.sub(r' \(код [^)]*\)', '', order_text)}\n\nЗаказ №{order.id}"
    return {"order_id": order.id, "text": message, "manager": manager,
            "url": f"https://t.me/{manager}?text={quote(message)}"}


ALLOWED_UPDATES = ["message", "business_connection", "business_message", "callback_query", "channel_post"]
# pending — пришёл в бота, ждёт «В панель» / «Не добавлять»; skipped — решили не добавлять
ORDER_STATUSES = ("draft", "pending", "skipped", "new", "paid", "ready", "shipped", "cancelled")


def business_on(db: Session) -> bool:
    st = db.get(Setting, "business")
    return bool(st and isinstance(st.value, dict) and st.value.get("enabled"))


async def notify_order(db: Session, order: Order):
    """Копия заказа админам в бота — с кнопками «В панель» / «Не добавлять».
    Никому не ушло (нет админов с ботом) — заказ сразу в панели, чтобы не потерялся."""
    user = order.customer or {}
    who = " ".join(x for x in [user.get("first_name"), user.get("last_name")] if x) or "Покупатель"
    if user.get("username"):
        who += f" (@{user['username']})"
    copy = f"🛒 Заказ №{order.id}\n{who}\n\n{order.text}"
    if user.get("id"):
        copy += f"\n\nНаписать: tg://user?id={user['id']}"
    kb = {"inline_keyboard": [[{"text": "✅ В панель", "callback_data": f"ord:add:{order.id}"},
                               {"text": "✖ Не добавлять", "callback_data": f"ord:skip:{order.id}"}]]}
    sent = 0
    for a in db.scalars(select(Admin).where(Admin.notify.is_(True))):
        if a.telegram_id:
            r = await tg.call("sendMessage", chat_id=a.telegram_id, text=copy, reply_markup=kb)
            sent += 1 if r.get("ok") else 0
    if not sent and order.status == "pending":
        order.status, order.status_at = "new", datetime.utcnow()
        db.commit()


async def on_order_button(db: Session, cq: dict):
    """Кнопка под заказом в боте: «В панель» — заказ появляется в «Новых», «Не добавлять» — уходит в «Не добавлены»."""
    frm = cq.get("from") or {}
    m = re.fullmatch(r"ord:(add|skip):(\d+)", cq.get("data") or "")
    admin = db.scalars(select(Admin).where(Admin.telegram_id == frm.get("id"))).first() if frm.get("id") else None
    if not m or not admin:
        await tg.call("answerCallbackQuery", callback_query_id=cq.get("id"), text="Нет доступа")
        return
    act, order = m.group(1), db.get(Order, int(m.group(2)))
    if not order:
        await tg.call("answerCallbackQuery", callback_query_id=cq.get("id"), text="Заказ удалён")
        return
    if order.status == "pending":
        order.status, order.status_at = ("new" if act == "add" else "skipped"), datetime.utcnow()
        db.commit()
        note = "✅ Добавлен в панель" if act == "add" else "✖ Не добавлен в панель"
    else:
        note = "Уже решено: " + ("в панели" if order.status not in ("skipped", "draft") else "не добавлен")
    await tg.call("answerCallbackQuery", callback_query_id=cq.get("id"), text=note)
    msg = cq.get("message") or {}
    if msg.get("message_id"):   # под сообщением вместо кнопок — что решили
        await tg.call("editMessageText", chat_id=msg["chat"]["id"], message_id=msg["message_id"],
                      text=(msg.get("text") or "")[:3900] + "\n\n" + note)


ORDER_RE = re.compile(r"Заказ\s*№\s*(\d+)")


async def on_business_update(db: Session, upd: dict):
    """Telegram Business: менеджер подключил бота к своему аккаунту — бот видит его личные переписки.
    Как только покупатель отправил менеджеру сообщение с «Заказ №N», заказ становится новым."""
    bc = upd.get("business_connection")
    if bc:
        u = bc.get("user") or {}
        val = {"id": bc.get("id"), "user_id": u.get("id"), "username": u.get("username"), "enabled": bool(bc.get("is_enabled"))}
        st = db.get(Setting, "business")
        if st:
            st.value = val
        else:
            db.add(Setting(key="business", value=val))
        db.commit()
        return
    msg = upd.get("business_message")
    if not msg:
        return
    st = db.get(Setting, "business")
    bcv = st.value if st and isinstance(st.value, dict) else {}
    sender = (msg.get("from") or {}).get("id")
    if not sender or sender == bcv.get("user_id"):   # свои сообщения менеджера не считаем
        return
    m = ORDER_RE.search(msg.get("text") or msg.get("caption") or "")
    if not m:
        return
    order = db.get(Order, int(m.group(1)))
    # заказ подтверждает только тот, кто его оформил
    if not order or order.status != "draft" or (order.customer or {}).get("id") != sender:
        return
    order.status, order.status_at = "pending", datetime.utcnow()
    db.commit()
    await notify_order(db, order)


@app.put("/api/admin/orders/{oid}")
def order_update(oid: int, data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Доска заказов: перенос между колонками и заметка."""
    o = db.get(Order, oid) or _404()
    if "status" in data:
        if data["status"] not in ORDER_STATUSES:
            raise HTTPException(400, "Неизвестный статус")
        if data["status"] != o.status:
            # отменили заказ — промокод снова можно применить; вернули из отменённых — код снова занят
            c = db.scalars(select(PromoCode).where(PromoCode.code == o.promo_code)).first() if o.promo_code else None
            if c and data["status"] == "cancelled":
                promocodes.release(c, o.id)
            elif c and o.status == "cancelled" and not any(u.get("order_id") == o.id for u in c.uses or []):
                promocodes.use(c, o.id, o.customer or {})
            o.status, o.status_at = data["status"], datetime.utcnow()
    if "note" in data:
        o.note = str(data["note"] or "")[:2000]
    db.commit()
    return row(o) | {"created_at": o.created_at.isoformat(),
                     "status_at": o.status_at.isoformat() if o.status_at else None}


@app.delete("/api/admin/orders/{oid}")
def order_delete(oid: int, admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Удалить заказ насовсем (с доски). Промокод, если был, снова можно использовать."""
    o = db.get(Order, oid) or _404()
    c = db.scalars(select(PromoCode).where(PromoCode.code == o.promo_code)).first() if o.promo_code else None
    if c and o.status != "cancelled":
        promocodes.release(c, o.id)
    db.delete(o)
    db.commit()
    return {"ok": True}


# ---------------- бот ----------------

@app.post("/bot/webhook/{secret}")
async def bot_webhook(secret: str, request: Request, db: Session = Depends(get_db)):
    import hmac as _hmac
    header = request.headers.get("x-telegram-bot-api-secret-token", "")
    if not (_hmac.compare_digest(secret, WEBHOOK_SECRET) and _hmac.compare_digest(header, WEBHOOK_SECRET)):
        raise HTTPException(403)
    upd = await request.json()
    if upd.get("callback_query"):
        cq = upd["callback_query"]
        if (cq.get("data") or "").startswith("post:"):
            await on_post_button(db, cq)
        elif (cq.get("data") or "").startswith("att:"):
            await on_attach_button(db, cq)
        else:
            await on_order_button(db, cq)
        return {"ok": True}
    if upd.get("channel_post"):
        await on_channel_post(db, upd["channel_post"])
        return {"ok": True}
    if upd.get("business_connection") or upd.get("business_message"):
        await on_business_update(db, upd)
        return {"ok": True}
    msg = upd.get("message") or {}
    chat = msg.get("chat", {})
    if chat.get("type") == "private" and (msg.get("text") or msg.get("caption")) and not (msg.get("text") or "").startswith("/"):
        if await on_draft_text(db, msg):
            return {"ok": True}
    if (msg.get("text") or "").startswith("/start") and chat.get("id"):
        find_admin(db, msg.get("from", {}))   # админ без id — привяжется при /start
        s = get_settings(db)
        await tg.call("sendMessage", chat_id=chat["id"],
                      text=f"{s.get('shop_name')}\n{s.get('tagline', '')}\n\nОткройте витрину 👇",
                      reply_markup={"inline_keyboard": [[{"text": "🖼 Открыть витрину",
                                                          "web_app": {"url": f"{PUBLIC_URL}/app/?v={VERSION}"}}]]})
    return {"ok": True}


# ---------------- вход в админку ----------------

@app.get("/api/admin/config")
async def admin_config():
    return {"bot_username": await tg.bot_username(), "dev_login": DEV_LOGIN}


@app.post("/api/admin/login/widget")
def login_widget(request: Request, data: dict = Body(...), db: Session = Depends(get_db)):
    rate_limit(f"login:{client_ip(request)}", 10, 60)
    user = tg.verify_login_widget(data, max_age=600)     # подпись не старше 10 минут
    if not user:
        raise HTTPException(401, "Подпись Telegram не прошла проверку")
    admin = find_admin(db, user)
    if not admin:
        raise HTTPException(403, "Этого аккаунта нет в списке админов")
    if not admin.username and user.get("username"):
        admin.username = user["username"]
        db.commit()
    resp = JSONResponse({"ok": True})
    set_session_cookie(resp, admin)
    return resp


@app.post("/api/admin/login/dev")
def login_dev(db: Session = Depends(get_db)):
    if not DEV_LOGIN:
        raise HTTPException(404)
    admin = db.scalars(select(Admin).limit(1)).first()
    resp = JSONResponse({"ok": True})
    set_session_cookie(resp, admin)
    return resp


@app.post("/api/admin/logout")
def logout(everywhere: bool = False, admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    if everywhere:  # все сессии на всех компьютерах становятся недействительными
        admin.token_version = (admin.token_version or 0) + 1
        db.commit()
    resp = JSONResponse({"ok": True})
    clear_session_cookie(resp)
    return resp


# ---------------- админка: данные ----------------

ENTITIES = {
    "categories": Category, "types": ProductType, "options": Option, "values": OptionValue,
    "frames": Frame, "products": Product, "promos": Promo, "admins": Admin,
}


@app.get("/api/admin/me")
def admin_me(admin: Admin = Depends(current_admin)):
    return row(admin)


@app.get("/api/admin/data")
def admin_data(admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    types = type_tree(db)
    tmap = {t["id"]: t for t in types}
    settings = get_settings(db)
    settings["manager"] = manager_username(settings)
    promos = []
    for p in db.scalars(select(Promo).order_by(Promo.sort, Promo.id)):
        d = row(p)
        d["image_url"] = f"/media/{p.image_key}" if p.image_key else None
        promos.append(d)
    orders = [row(o) | {"created_at": o.created_at.isoformat(), "status_at": o.status_at.isoformat() if o.status_at else None}
              for o in db.scalars(select(Order).order_by(Order.id.desc()).limit(300))]
    return {
        "me": row(admin),
        "settings": settings,
        "categories": categories(db, only_active=False),
        "types": types,
        "frames": frames_list(db),
        "products": [product_dict(p, tmap) for p in db.scalars(select(Product).order_by(Product.sort, Product.id.desc()))],
        "promos": promos,
        "admins": [row(a) for a in db.scalars(select(Admin).order_by(Admin.id))],
        "orders": orders,
        "codes": [promocodes.admin_row(c) for c in db.scalars(select(PromoCode).order_by(PromoCode.id.desc()))],
        "business": (db.get(Setting, "business").value if db.get(Setting, "business") else None),
        "hit_stats": dict(order_counts(db, settings.get("hits_days") or 30)),
        "hits": hit_ids(db, settings, db.scalars(select(Product).where(Product.is_active.is_(True))).all()),
        "webhook_hint": bool(PUBLIC_URL),
    }


def _clean(model, data: dict) -> dict:
    cols = {c.name for c in model.__table__.columns} - {"id", "created_at", "token_version"}
    out = {k: v for k, v in data.items() if k in cols}
    if model is Product and "photo_keys" in data:
        out["photos"] = data["photo_keys"]
    if model is Product and "hit" in out and out["hit"] not in ("auto", "pin", "hide"):
        out["hit"] = "auto"
    if model is Category:
        if "tile" in out and out["tile"] not in ("sq", "wide", "tall", "big"):
            out["tile"] = "sq"
        for k, lo, hi in (("cover_x", 0, 1), ("cover_y", 0, 1), ("cover_zoom", 1, 3)):
            if k in out:
                try:
                    out[k] = min(hi, max(lo, float(out[k])))
                except (TypeError, ValueError):
                    out.pop(k)
    if model is Promo and "kind" in out and out["kind"] not in ("banner", "bundle3"):
        out["kind"] = "banner"
    if model is Admin and out.get("username"):
        out["username"] = out["username"].lstrip("@")
    for k, v in list(out.items()):  # пустые строки в числовых полях → None
        if v == "" and k.endswith(("_id", "_cm")):
            out[k] = None
    return out


# ---------------- админка: скидки с таймером ----------------

@app.put("/api/admin-sale")
def save_sale(data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    try:
        ids = sorted({int(x) for x in data.get("product_ids") or []})
        prices = {str(k): int(v) for k, v in (data.get("prices") or {}).items() if v not in (None, "")}
        pics = [int(x) if x else None for x in list(data.get("pics") or [])[:2]]   # картины на плашке; пусто — подберутся сами
    except (TypeError, ValueError, AttributeError):
        raise HTTPException(400, "Проверьте картины и цены")
    for k, v in prices.items():
        m = re.fullmatch(r"\d+:[\d-]*:(\d+)", k)
        if not m:
            raise HTTPException(400, "Проверьте картины и цены")
        if not 0 < v < int(m.group(1)):
            raise HTTPException(400, f"Цена со скидкой должна быть меньше обычной ({m.group(1)})")
    sale = {"active": bool(data.get("active")), "ends_at": str(data.get("ends_at") or "")[:40], "product_ids": ids, "prices": prices, "pics": pics}
    if sale["active"]:
        if not ids:
            raise HTTPException(400, "Выберите хотя бы одну картину")
        if not prices:
            raise HTTPException(400, "Укажите хотя бы одну цену со скидкой")
        if not sale_left_ms(sale):
            raise HTTPException(400, "Укажите дату окончания в будущем")
    st = db.get(Setting, "sale")
    if st:
        st.value = sale
    else:
        db.add(Setting(key="sale", value=sale))
    db.commit()
    return sale


# ---------------- админка: промокоды ----------------

@app.post("/api/admin-codes/generate")
def codes_generate(data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Пачка одноразовых кодов WG-XXXXX: от 1 до 20 штук с одной скидкой."""
    try:
        n = int(data.get("count") or 1)
    except (TypeError, ValueError):
        n = 0
    if not 1 <= n <= 20:
        raise HTTPException(400, "Количество — от 1 до 20")
    fields = promocodes.clean({k: data.get(k) for k in ("kind", "value", "expires_at", "note")})
    made = []
    for _ in range(n):
        c = PromoCode(code=promocodes.new_code(db), single=True, max_uses=1, **fields)
        db.add(c)
        db.flush()
        made.append(c)
    db.commit()
    return [promocodes.admin_row(c) for c in made]


@app.post("/api/admin-codes")
def codes_create(data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Свой промокод-слово для акции: NEWYEAR и т. п."""
    code = promocodes.norm(data.get("code"))
    if not promocodes.CODE_RE.match(code):
        raise HTTPException(400, "Код — от 3 до 30 букв и цифр, можно дефис")
    if db.scalar(select(PromoCode.id).where(PromoCode.code == code)):
        raise HTTPException(409, "Такой промокод уже есть")
    fields = promocodes.clean({k: data.get(k) for k in ("kind", "value", "expires_at", "max_uses", "note")})
    c = PromoCode(code=code, single=False, **fields)
    db.add(c)
    db.commit()
    return promocodes.admin_row(c)


@app.put("/api/admin-codes/{cid}")
def codes_update(cid: int, data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    c = db.get(PromoCode, cid) or _404()
    fields = promocodes.clean({k: v for k, v in data.items() if k in ("value", "expires_at", "max_uses", "note", "is_active")} | {"_kind": c.kind},
                              partial=True)
    if c.single:
        fields.pop("max_uses", None)
    for k, v in fields.items():
        setattr(c, k, v)
    db.commit()
    return promocodes.admin_row(c)


@app.delete("/api/admin-codes/{cid}")
def codes_delete(cid: int, admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    c = db.get(PromoCode, cid) or _404()
    db.delete(c)
    db.commit()
    return {"ok": True}


@app.post("/api/admin/{entity}")
def create(entity: str, data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    model = ENTITIES.get(entity) or _404()
    fields = _clean(model, data)
    if "sort" in {c.name for c in model.__table__.columns} and "sort" not in data:
        from sqlalchemy import func
        if model is Product:   # новый товар — первым в списке
            fields["sort"] = (db.scalar(select(func.min(Product.sort))) or 0) - 1
        else:                  # остальное — в конец
            fields["sort"] = (db.scalar(select(func.max(model.sort))) or 0) + 1
    # категория-фильм по названию картины: если не выбрана или выбрано «по названию»
    if model is Product and (fields.get("category_id") in (None, "auto")) and data.get("category_id", "auto") == "auto":
        fields["category_id"] = work_category(db, fields.get("title") or "")
    elif model is Product and fields.get("category_id") == "auto":
        fields["category_id"] = None
    obj = model(**fields)
    db.add(obj)
    db.commit()
    return row(obj)


@app.put("/api/admin/{entity}/{oid}")
def update(entity: str, oid: int, data: dict = Body(...), admin: Admin = Depends(current_admin),
           db: Session = Depends(get_db)):
    model = ENTITIES.get(entity) or _404()
    obj = db.get(model, oid) or _404()
    old_keys = _keys(obj)
    fields = _clean(model, data)
    # «по названию картины» — категория-фильм из названия; пусто — без категории (убрали из категории)
    if model is Product and fields.get("category_id") == "auto":
        fields["category_id"] = work_category(db, fields.get("title") or obj.title)
    for k, v in fields.items():
        setattr(obj, k, v)
    db.commit()
    for k in old_keys - _keys(obj):  # убираем заменённые картинки
        storage.delete(k)
    return row(obj)


@app.delete("/api/admin/{entity}/{oid}")
def remove(entity: str, oid: int, admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    model = ENTITIES.get(entity) or _404()
    obj = db.get(model, oid) or _404()
    if model is Admin and db.query(Admin).count() <= 1:
        raise HTTPException(400, "Нельзя удалить последнего админа")
    keys = _keys(obj)
    if model is ProductType:
        for o in db.scalars(select(Option).where(Option.type_id == oid)).all():
            _delete_option(db, o)
    if model is Option:
        _delete_option(db, obj)
    else:
        db.delete(obj)
    if model is Category:
        for c in db.scalars(select(Category).where(Category.parent_id == oid)):
            c.parent_id = None
        for p in db.scalars(select(Product).where(Product.category_id == oid)):
            p.category_id = None
    db.commit()
    for k in keys:
        storage.delete(k)
    return {"ok": True}


def _delete_option(db, o):
    for v in db.scalars(select(OptionValue).where(OptionValue.option_id == o.id)).all():
        db.delete(v)
    db.delete(o)


def _keys(obj) -> set:
    keys = {getattr(obj, k) for k in ("image_key", "large_key", "thumb_key", "texture_key") if hasattr(obj, k)}
    if isinstance(obj, Product):
        for ph in obj.photos or []:
            keys |= {ph.get("key"), ph.get("thumb")}
    return {k for k in keys if k}


def _404():
    raise HTTPException(404)


@app.post("/api/admin-frames/order")
def canvas_frames_order(data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Новый порядок рамок картин (id рамок сверху вниз) — номера на витрине пересчитываются."""
    fopt = canvas_frame_option(db)
    if not fopt:
        raise HTTPException(404)
    pos = {int(i): n for n, i in enumerate(data.get("ids", []), start=1)}
    for v in db.scalars(select(OptionValue).where(OptionValue.option_id == fopt.id)):
        if v.frame_id in pos:
            v.sort = pos[v.frame_id]
    db.commit()
    renumber_canvas_frames(db)
    return {"ok": True}


@app.put("/api/admin-frames/{fid}")
def canvas_frame_edit(fid: int, data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Код поставщика и «скрыта / показана». Скрытая уходит в конец, номера остальных сдвигаются."""
    f = db.get(Frame, fid)
    if not f:
        raise HTTPException(404)
    if "code" in data:
        f.code = str(data["code"] or "").strip()[:40]
    if "is_active" in data:
        on = bool(data["is_active"])
        if on and not f.is_active:   # вернули — встаёт в конец видимых
            fopt = canvas_frame_option(db)
            v = fopt and db.scalars(select(OptionValue).where(OptionValue.option_id == fopt.id, OptionValue.frame_id == f.id)).first()
            if v:
                v.sort = 999
        f.is_active = on
    db.commit()
    renumber_canvas_frames(db)
    return {"ok": True}


SORTABLE = {"categories", "types", "options", "values", "frames", "products", "promos"}


@app.post("/api/admin-reorder/{entity}")
def reorder(entity: str, data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Новый порядок после перетаскивания: ids сверху вниз."""
    if entity not in SORTABLE:
        raise HTTPException(404)
    model = ENTITIES[entity]
    ids = [int(i) for i in data.get("ids", [])]
    objs = {o.id: o for o in db.scalars(select(model).where(model.id.in_(ids)))}
    for pos, oid in enumerate(ids, start=1):
        if oid in objs:
            objs[oid].sort = pos
    db.commit()
    return {"ok": True}


@app.put("/api/admin-settings")
def save_settings(data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    for k, v in data.items():
        if k == "avatar_url":
            continue
        s = db.get(Setting, k)
        if s:
            s.value = v
        else:
            db.add(Setting(key=k, value=v))
    db.commit()
    return get_settings(db)


@app.post("/api/admin-upload/{kind}")
async def upload(kind: str, file: UploadFile = File(...), admin: Admin = Depends(current_admin)):
    data = await file.read()
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(413, "Файл больше 25 МБ")
    try:
        if kind == "artwork":
            return images.process_artwork(data)
        if kind == "photo":
            return images.process_simple(data, "photos")
        if kind == "frame_photo":
            try:
                return images.process_frame_photo(data)
            except ValueError:
                raise HTTPException(400, "Нужен PNG рамки с прозрачным окном внутри (как слой «РАМКА» из PSD)")
        if kind == "texture":
            return images.process_simple(data, "textures", max_side=2048)
        if kind == "avatar":
            return images.process_avatar(data)
        if kind == "promo":
            return images.process_simple(data, "promos", max_side=1400)
        if kind == "cover":
            return images.process_simple(data, "covers", max_side=1200)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(400, "Не получилось открыть картинку. Нужен PNG, JPG или WEBP.")
    raise HTTPException(404)


# ---------------- посты в канал ----------------
def _post_preview(key: str) -> str | None:
    """Картинка для предпросмотра в админке. Чистый оригинал витрина не раздаёт — его показывает только админке /api/admin-media."""
    if not key:
        return None
    if re.search(r"/orig\.[a-z]+$", key):
        return f"/api/admin-media?key={key}"
    return f"/media/{key}"


@app.get("/api/admin-media")
def admin_media(key: str, admin: Admin = Depends(current_admin)):
    """Чистое фото картины — только для админа (предпросмотр поста), покупателям не отдаётся."""
    if not re.fullmatch(r"products/[0-9a-f]{32}/orig\.[a-z]+", key):
        raise HTTPException(404)
    got = storage.get(key) or _404()
    return Response(content=got[0], media_type=got[1], headers={"Cache-Control": "private, max-age=3600"})


def _post_dict(p: ChannelPost) -> dict:
    d = {c.name: getattr(p, c.name) for c in ChannelPost.__table__.columns}
    for k in ("created_at", "send_at", "sent_at"):
        d[k] = d[k].isoformat() + "Z" if d[k] else None
    d["preview"] = _post_preview(p.photo_key)
    return d


def _post_fill(p: ChannelPost, data: dict, db: Session, sent: bool):
    """Поля поста из админки. У вышедшего меняются только текст, кнопки и «закрепить»."""
    if "text" in data:
        p.text = str(data["text"] or "")[:5000]
    if "buttons" in data:
        p.buttons = [{"kind": str(b.get("kind") or "link")[:10], "text": str(b.get("text") or "")[:60],
                      "url": str(b.get("url") or "")[:500]} for b in (data["buttons"] or [])[:8] if isinstance(b, dict)]
    if "pin" in data:
        p.pin = bool(data["pin"])
    if sent:
        return
    if "product_id" in data:
        p.product_id = int(data["product_id"]) if data["product_id"] else None
    if "photo_key" in data:
        key = str(data["photo_key"] or "")
        if key and not storage.get(key):
            raise HTTPException(400, "Фото не найдено")
        p.photo_key = key
    if "send_at" in data:
        p.send_at = datetime.fromisoformat(str(data["send_at"]).replace("Z", "+00:00")).replace(tzinfo=None) if data["send_at"] else None
    limit = posts.CAPTION_MAX if p.photo_key else posts.TEXT_MAX
    if posts.visible_len(p.text) > limit:
        raise HTTPException(400, f"Текст длиннее {limit} символов — Telegram не примет. Сократите, пожалуйста")
    if not p.text.strip() and not p.photo_key:
        raise HTTPException(400, "Пустой пост")


def _draft_admins(db: Session) -> list:
    return [a for a in db.scalars(select(Admin).where(Admin.notify.is_(True))) if a.telegram_id]


async def on_post_button(db: Session, cq: dict):
    """Кнопки под черновиком в личке бота."""
    frm = cq.get("from") or {}
    m = re.fullmatch(r"post:(pub|edit|del):(\d+)", cq.get("data") or "")
    admin = db.scalars(select(Admin).where(Admin.telegram_id == frm.get("id"))).first() if frm.get("id") else None
    ans = lambda t: tg.call("answerCallbackQuery", callback_query_id=cq.get("id"), text=t)
    if not m or not admin:
        return await ans("Нет доступа")
    act, post = m.group(1), db.get(ChannelPost, int(m.group(2)))
    if not post or post.status != "draft":
        return await ans("Этот черновик уже опубликован или удалён")
    s = get_settings(db)
    if act == "pub":
        ok = await posts.send(db, post, s)
        await ans("✅ Опубликовано в канале" if ok else "Не вышло: " + post.error[:150])
        if ok:
            await posts.refresh_drafts(post, s, "✅ Опубликовано в канале")
        else:
            post.status = "draft"
            db.commit()
    elif act == "edit":
        post.wait_chat = str(frm["id"])
        db.commit()
        await ans("Жду новый текст")
        await tg.call("sendMessage", chat_id=frm["id"],
                      text="✏️ Пришлите новый текст поста одним сообщением — заменю им текст черновика.\n"
                           "Жирный и курсив сохранятся. Фото и кнопки останутся прежними.")
    else:
        await posts.refresh_drafts(post, s, "🗑 Черновик удалён")
        db.delete(post)
        db.commit()
        await ans("Черновик удалён")


async def on_draft_text(db: Session, msg: dict) -> bool:
    """Админ прислал новый текст для черновика (после «✏️ Изменить текст»)."""
    chat = str(msg["chat"]["id"])
    post = db.scalars(select(ChannelPost).where(ChannelPost.status.in_(("draft", "attach", "sent")), ChannelPost.wait_chat == chat)
                      .order_by(ChannelPost.id.desc())).first()
    if not post:
        return False
    if post.attached:   # ищем картину по названию, которое прислал админ
        found = posts.search_products(db, msg.get("text") or "")
        if not found:
            await tg.call("sendMessage", chat_id=chat, text="Не нашёл такую картину. Напишите иначе, например: Sopranos 23")
            return True
        post.wait_chat = ""
        db.commit()
        if len(found) == 1:
            await _att_set(db, post, found[0].id)
            await tg.call("sendMessage", chat_id=chat, text=f"Картина: {found[0].title} ✓ — выберите кнопки в сообщении выше.")
        else:
            await tg.call("sendMessage", chat_id=chat, text="Какая из них?", reply_markup={"inline_keyboard": [
                [{"text": p.title + (" [постер]" if _is_poster(db, p) else ""), "callback_data": f"att:set:{post.id}:{p.id}"}] for p in found]})
        return True
    text = posts.entities_to_markup(msg.get("text") or msg.get("caption") or "", msg.get("entities") or msg.get("caption_entities"))
    limit = posts.CAPTION_MAX if post.photo_key else posts.TEXT_MAX
    if posts.visible_len(text) > limit:
        await tg.call("sendMessage", chat_id=chat, text=f"Слишком длинно: {posts.visible_len(text)} символов, можно до {limit}. Сократите и пришлите ещё раз.")
        return True
    post.text, post.wait_chat = text, ""
    db.commit()
    await posts.refresh_drafts(post, get_settings(db))
    await tg.call("sendMessage", chat_id=chat, text="✅ Текст черновика обновлён — проверьте выше и жмите «Опубликовать».")
    return True


_seen_albums: set = set()


def _is_poster(db: Session, p: Product) -> bool:
    t = db.get(ProductType, p.type_id)
    return bool(t and (t.base or "canvas") == "poster")


def _att_text(db: Session, post: ChannelPost, note: str = "") -> str:
    prod = db.get(Product, post.product_id) if post.product_id else None
    snippet = (post.text or "").strip().split("\n")[0][:90] or "(без текста)"
    who = f"🖼 Картина: {prod.title}{' [постер]' if _is_poster(db, prod) else ''}" if prod else "🖼 Картину в тексте не нашёл — кнопка поведёт на всю галерею"
    link = posts.post_link({"id": post.chat_id, "username": post.error or None}, post.message_id)
    body = f"📢 Новый пост в канале:\n«{snippet}»\n{link}\n\n{who}"
    return body + (f"\n\n{note}" if note else "\n\nКакие кнопки поставить под постом?")


# наборы кнопок под постом кента: код → какие кнопки
ATT_SETS = {"pm": ("product", "manager"), "am": ("app", "manager"), "p": ("product",), "a": ("app",), "m": ("manager",)}


def _att_kb(post: ChannelPost) -> dict:
    """Выбор набора кнопок. «Картина» — только если картина найдена."""
    i, has = post.id, bool(post.product_id)
    rows = []
    if has:
        rows.append([{"text": "🖼 Картина + 💬 Менеджер", "callback_data": f"att:p:{i}:pm"}])
    rows.append([{"text": "🛍 Вся витрина + 💬 Менеджер", "callback_data": f"att:p:{i}:am"}])
    rows.append(([{"text": "🖼 Только картина", "callback_data": f"att:p:{i}:p"}] if has else [])
                + [{"text": "🛍 Только витрина", "callback_data": f"att:p:{i}:a"}])
    rows.append([{"text": "💬 Только менеджер", "callback_data": f"att:p:{i}:m"}])
    rows.append([{"text": "🔍 Другая картина", "callback_data": f"att:pick:{i}"},
                 {"text": "✖ Без кнопок", "callback_data": f"att:no:{i}"}])
    return {"inline_keyboard": rows}


def _att_done_kb(post: ChannelPost) -> dict:
    return {"inline_keyboard": [[{"text": "🔁 Поменять кнопки", "callback_data": f"att:chg:{post.id}"}]]}


async def _att_refresh(db: Session, post: ChannelPost, note: str = "", kb: dict | None = None):
    for chat, mid in post.previews or []:
        await tg.call("editMessageText", chat_id=chat, message_id=mid, text=_att_text(db, post, note),
                      link_preview_options={"is_disabled": True},
                      reply_markup=kb if kb is not None else ({"inline_keyboard": []} if note else _att_kb(post)))


async def _att_set(db: Session, post: ChannelPost, pid: int | None):
    post.product_id = pid
    db.commit()
    await _att_refresh(db, post, "", _att_kb(post))


async def on_channel_post(db: Session, m: dict):
    """Кент опубликовал пост сам (с премиум-эмодзи) — предлагаем админам прикрепить к нему кнопки."""
    chat = m.get("chat") or {}
    want = (get_settings(db).get("post_channel") or "").strip()
    if not want or (str(chat.get("id")) != want and (chat.get("username") or "").lower() != want.lstrip("@").lower()):
        return
    if db.scalars(select(ChannelPost).where(ChannelPost.chat_id == str(chat["id"]), ChannelPost.message_id == m.get("message_id"))).first():
        return   # пост, который выложил сам бот
    text = m.get("text") or m.get("caption") or ""
    if not (text or m.get("photo") or m.get("video") or m.get("animation")):
        return   # служебные сообщения (закреп и т.п.)
    admins = _draft_admins(db)
    if m.get("media_group_id"):
        if m["media_group_id"] in _seen_albums:
            return
        _seen_albums.add(m["media_group_id"])
        for a in admins:
            await tg.call("sendMessage", chat_id=a.telegram_id, text="📢 В канале новый пост-альбом. К альбому Telegram не даёт прикрепить кнопки — "
                                                                      "для кнопок публикуйте пост с одним фото (или текстом).")
        return
    prod = posts.guess_product(db, text)
    post = ChannelPost(status="attach", attached=True, chat_id=str(chat["id"]), message_id=m["message_id"], text=text[:300],
                       error=chat.get("username") or "", product_id=prod.id if prod else None, sent_at=datetime.utcnow())
    post.buttons = [{"kind": "product" if prod else "app", "text": posts.DEFAULT_BTN["product" if prod else "app"]},
                    {"kind": "manager", "text": posts.DEFAULT_BTN["manager"]}]
    db.add(post)
    db.commit()
    out = []
    for a in admins:
        r = await tg.call("sendMessage", chat_id=a.telegram_id, text=_att_text(db, post), reply_markup=_att_kb(post),
                          link_preview_options={"is_disabled": True})
        if r.get("ok"):
            out.append([str(a.telegram_id), r["result"]["message_id"]])
    post.previews = out
    db.commit()


async def on_attach_button(db: Session, cq: dict):
    """Кнопки в личке под предложением: выбрать набор кнопок, другую картину, без кнопок; потом — «Поменять кнопки»."""
    frm = cq.get("from") or {}
    m = re.fullmatch(r"att:(add|app|p|pick|no|set|chg):(\d+)(?::(\w+))?", cq.get("data") or "")
    admin = db.scalars(select(Admin).where(Admin.telegram_id == frm.get("id"))).first() if frm.get("id") else None
    ans = lambda t: tg.call("answerCallbackQuery", callback_query_id=cq.get("id"), text=t)
    if not m or not admin:
        return await ans("Нет доступа")
    act, post = m.group(1), db.get(ChannelPost, int(m.group(2)))
    if not post or not post.attached or post.status not in ("attach", "sent"):
        return await ans("Этого поста уже нет")
    s = get_settings(db)
    if act == "chg":   # кнопки уже стоят — показываем выбор заново
        await _att_refresh(db, post, "", _att_kb(post))
        return await ans("Выберите новые кнопки")
    if act == "set":
        post.product_id = int(m.group(3))
        db.commit()
        await _att_refresh(db, post, "", _att_kb(post))
        return await ans("Картина выбрана — выберите кнопки")
    if act == "pick":
        post.wait_chat = str(frm["id"])
        db.commit()
        await ans("Напишите название картины")
        return await tg.call("sendMessage", chat_id=frm["id"], text="🔍 Напишите название картины, например: Sopranos 23 или American Psycho 1")
    if act == "no":
        if post.status == "sent":   # убрать уже поставленные кнопки
            post.buttons = []
            await posts.attach_buttons(post, s)
            await _att_refresh(db, post, "✖ Кнопки убраны", _att_done_kb(post))
            db.commit()
        else:
            await _att_refresh(db, post, "✖ Оставили без кнопок")
            db.delete(post)
            db.commit()
        return await ans("Без кнопок")
    code = m.group(3) if act == "p" else ("am" if act == "app" else ("pm" if post.product_id else "am"))
    kinds = ATT_SETS.get(code or "", ())
    if "product" in kinds and not post.product_id:
        return await ans("Картина не выбрана — нажмите «Другая картина»")
    post.buttons = [{"kind": k, "text": posts.DEFAULT_BTN[k]} for k in kinds]
    db.commit()
    r = await posts.attach_buttons(post, s)
    if not r.get("ok") and "not modified" not in (r.get("description") or ""):
        return await ans("Не получилось: " + (r.get("description") or "")[:150] + " — у бота есть право «Редактировать сообщения»?")
    post.status, post.wait_chat = "sent", ""
    db.commit()
    names = {"product": "🖼 Картина", "app": "🛍 Витрина", "manager": "💬 Менеджер"}
    await _att_refresh(db, post, "✅ Кнопки под постом: " + " + ".join(names[k] for k in kinds), _att_done_kb(post))
    await ans("✅ Готово")


@app.get("/api/admin-posts")
def posts_list(admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    s = get_settings(db)
    return {"posts": [_post_dict(p) for p in db.scalars(select(ChannelPost).order_by(ChannelPost.id.desc()).limit(200))],
            "channel": s.get("post_channel") or ""}


@app.get("/api/admin-posts/photos/{pid}")
def posts_photos(pid: int, admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    p = db.get(Product, pid) or _404()
    return [{**o, "preview": _post_preview(o["key"])} for o in posts.product_photo_options(p)]


@app.post("/api/admin-posts")
async def posts_create(data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    p = ChannelPost(status="scheduled")
    _post_fill(p, data, db, sent=False)
    if data.get("draft") and not p.photo_key and p.product_id:   # черновик о новой картине — чистое фото по умолчанию
        prod = db.get(Product, p.product_id)
        opts = posts.product_photo_options(prod) if prod else []
        p.photo_key = opts[0]["key"] if opts else ""
    db.add(p)
    db.commit()
    if data.get("draft"):
        p.send_at = None
        await posts.send_draft(db, p, get_settings(db), _draft_admins(db))
    elif not p.send_at or p.send_at <= datetime.utcnow():
        await posts.send(db, p, get_settings(db))
    return _post_dict(p)


@app.put("/api/admin-posts/{post_id}")
async def posts_update(post_id: int, data: dict = Body(...), admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    p = db.get(ChannelPost, post_id) or _404()
    sent, was_draft = p.status == "sent", p.status == "draft"
    _post_fill(p, data, db, sent=sent)
    db.commit()
    if was_draft and data.get("draft"):   # остаётся черновиком — обновляем его у админов в боте
        p.send_at = None
        db.commit()
        await posts.refresh_drafts(p, get_settings(db))
        return _post_dict(p)
    if was_draft:
        s = get_settings(db)
        p.status, p.error = "scheduled", ""
        db.commit()
        if not p.send_at or p.send_at <= datetime.utcnow():
            if await posts.send(db, p, s):
                await posts.refresh_drafts(p, s, "✅ Опубликовано в канале")
        else:
            await posts.refresh_drafts(p, s, "🕒 Запланировано из админки")
        return _post_dict(p)
    if sent:
        r = await posts.edit(db, p, get_settings(db))
        if not r["ok"]:
            raise HTTPException(400, r["error"])
    else:
        p.status, p.error = "scheduled", ""
        db.commit()
        if not p.send_at or p.send_at <= datetime.utcnow():
            await posts.send(db, p, get_settings(db))
    return _post_dict(p)


@app.delete("/api/admin-posts/{post_id}")
async def posts_delete(post_id: int, from_channel: int = 0, admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Убрать пост из списка; с from_channel=1 — ещё и удалить его из канала."""
    p = db.get(ChannelPost, post_id) or _404()
    if p.status == "draft":
        await posts.refresh_drafts(p, get_settings(db), "🗑 Черновик удалён")
    if from_channel and p.status == "sent" and p.message_id:
        r = await tg.call("deleteMessage", chat_id=p.chat_id, message_id=p.message_id)
        if not r.get("ok"):
            raise HTTPException(400, "Не получилось удалить из канала: " + (r.get("description") or ""))
    db.delete(p)
    db.commit()
    return {"ok": True}


@app.post("/api/admin-posts/check")
async def posts_check(admin: Admin = Depends(current_admin), db: Session = Depends(get_db)):
    """Проверка канала: бот там админ и может публиковать?"""
    chat = (get_settings(db).get("post_channel") or "").strip()
    if not chat:
        return {"ok": False, "text": "Канал не указан"}
    c = await tg.call("getChat", chat_id=chat)
    if not c.get("ok"):
        return {"ok": False, "text": "Бот не видит канал — добавьте его в канал админом. (" + (c.get("description") or "") + ")"}
    me = await tg.call("getMe")
    m = await tg.call("getChatMember", chat_id=chat, user_id=me.get("result", {}).get("id"))
    st = m.get("result", {})
    title = c["result"].get("title", chat)
    if st.get("status") != "administrator" or not st.get("can_post_messages", True):
        return {"ok": False, "text": f"«{title}»: бот не админ или нет права публиковать"}
    return {"ok": True, "text": f"«{title}» — бот может публиковать ✓"}


@app.post("/api/admin-bot/setup")
async def bot_setup(admin: Admin = Depends(current_admin)):
    """Подключает бота к витрине: webhook для /start и кнопка меню «Витрина»."""
    if not PUBLIC_URL:
        raise HTTPException(400, "Задайте переменную PUBLIC_URL (адрес сервиса на Railway)")
    r1 = await tg.call("setWebhook", url=f"{PUBLIC_URL}/bot/webhook/{WEBHOOK_SECRET}", secret_token=WEBHOOK_SECRET,
                       allowed_updates=ALLOWED_UPDATES, drop_pending_updates=True)
    r2 = await tg.call("setChatMenuButton",
                       menu_button={"type": "web_app", "text": "Витрина", "web_app": {"url": f"{PUBLIC_URL}/app/?v={VERSION}"}})
    return {"webhook": r1, "menu_button": r2}
