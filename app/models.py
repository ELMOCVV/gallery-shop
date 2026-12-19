"""Модели. Всё, что видит покупатель, настраивается из админки — в коде ничего не зашито.

Тип товара (Холст, Постер…) → у типа опции (Размер, Версия, Рамка…) → у опции значения.
Опция может появляться только при выбранном значении другой опции (Рамка — только у Премиум).
Опции с affects_price образуют комбинацию, на которую в товаре задаётся цена;
остальные опции могут давать доплату (price_delta).
"""
from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, Float, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


class Category(Base):
    __tablename__ = "categories"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("categories.id", ondelete="SET NULL"), nullable=True)
    sort: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    cover_key: Mapped[str | None] = mapped_column(String(300), nullable=True)  # своя обложка плитки; пусто = картина из категории
    # категория — это фильм или сериал. Плитка на главной: размер и обложка-картина с кадрированием
    tile: Mapped[str] = mapped_column(String(8), default="sq")          # sq | wide | tall | big
    cover_product_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cover_x: Mapped[float] = mapped_column(Float, default=0.5)         # точка кадра 0..1
    cover_y: Mapped[float] = mapped_column(Float, default=0.5)
    cover_zoom: Mapped[float] = mapped_column(Float, default=1.0)      # 1..3
    on_home: Mapped[bool] = mapped_column(Boolean, default=False)      # плитка на главной; остальные — в «Другое»


class Frame(Base):
    """Шаблон рамки: цвет или текстура (полоса профиля багета), ширина в см, стекло."""
    __tablename__ = "frames"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(20), default="color")   # color | texture | photo
    slice_px: Mapped[int | None] = mapped_column(Integer, nullable=True)  # photo: толщина рамки на фото, px
    color: Mapped[str] = mapped_column(String(20), default="#1a1a1a")
    texture_key: Mapped[str | None] = mapped_column(String(300), nullable=True)
    width_cm: Mapped[float] = mapped_column(Float, default=2.0)
    mat_cm: Mapped[float] = mapped_column(Float, default=0.0)        # паспарту
    glass: Mapped[bool] = mapped_column(Boolean, default=False)
    number: Mapped[int | None] = mapped_column(Integer, nullable=True)  # «Рамка 3» в заказе
    code: Mapped[str] = mapped_column(String(40), default="")          # код у поставщика (имя файла макапа): 101-434
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)     # скрытую рамку на витрине не предлагаем
    sort: Mapped[int] = mapped_column(Integer, default=0)


class ProductType(Base):
    __tablename__ = "product_types"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    base: Mapped[str] = mapped_column(String(20), default="canvas")  # canvas | poster — как рисовать основу
    sort: Mapped[int] = mapped_column(Integer, default=0)


class Option(Base):
    __tablename__ = "options"
    id: Mapped[int] = mapped_column(primary_key=True)
    type_id: Mapped[int] = mapped_column(ForeignKey("product_types.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(20), default="choice")  # size | choice | frame
    affects_price: Mapped[bool] = mapped_column(Boolean, default=False)
    visible_if_value_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sort: Mapped[int] = mapped_column(Integer, default=0)


class OptionValue(Base):
    __tablename__ = "option_values"
    id: Mapped[int] = mapped_column(primary_key=True)
    option_id: Mapped[int] = mapped_column(ForeignKey("options.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    width_cm: Mapped[float | None] = mapped_column(Float, nullable=True)   # для размера
    height_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    frame_id: Mapped[int | None] = mapped_column(Integer, nullable=True)   # для рамки
    price_delta: Mapped[int] = mapped_column(Integer, default=0)
    sort: Mapped[int] = mapped_column(Integer, default=0)


class Product(Base):
    __tablename__ = "products"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    type_id: Mapped[int | None] = mapped_column(ForeignKey("product_types.id", ondelete="SET NULL"), nullable=True)
    category_id: Mapped[int | None] = mapped_column(ForeignKey("categories.id", ondelete="SET NULL"), nullable=True)
    image_key: Mapped[str | None] = mapped_column(String(300), nullable=True)
    large_key: Mapped[str | None] = mapped_column(String(300), nullable=True)
    thumb_key: Mapped[str | None] = mapped_column(String(300), nullable=True)
    image_w: Mapped[int] = mapped_column(Integer, default=0)
    image_h: Mapped[int] = mapped_column(Integer, default=0)
    crop_x: Mapped[float] = mapped_column(Float, default=0.5)   # главная точка кадра (0..1), вокруг неё обрезка
    crop_y: Mapped[float] = mapped_column(Float, default=0.5)
    photos: Mapped[list] = mapped_column(JSON, default=list)          # реальные фото: [{"key":..., "thumb":...}]
    enabled_values: Mapped[list] = mapped_column(JSON, default=list)  # id значений, отмеченных галочками
    prices: Mapped[dict] = mapped_column(JSON, default=dict)          # {"12-34": 1500}
    badges: Mapped[list] = mapped_column(JSON, default=list)          # ["Хит", "Новинка"]
    tags: Mapped[str] = mapped_column(Text, default="")              # для поиска: фильм, сериал, герои на рус/укр/англ
    pref_values: Mapped[list] = mapped_column(JSON, default=list)     # что показывать на превью: например белая рамка у постера
    hit: Mapped[str] = mapped_column(String(10), default="auto")      # auto — по заказам | pin — всегда в хитах | hide — никогда
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class Promo(Base):
    __tablename__ = "promos"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    text: Mapped[str] = mapped_column(Text, default="")
    image_key: Mapped[str | None] = mapped_column(String(300), nullable=True)
    kind: Mapped[str] = mapped_column(String(20), default="banner")    # banner — просто баннер | bundle3 — акция 1+1=3
    link_type: Mapped[str] = mapped_column(String(20), default="none")  # none | category | product | url
    link_value: Mapped[str] = mapped_column(String(300), default="")
    pic1_id: Mapped[int | None] = mapped_column(Integer, nullable=True)   # 1+1=3: картины на плашке (пусто — бестселлеры)
    pic2_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    starts_at: Mapped[str] = mapped_column(String(10), default="")     # YYYY-MM-DD, пусто = без ограничения
    ends_at: Mapped[str] = mapped_column(String(10), default="")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort: Mapped[int] = mapped_column(Integer, default=0)


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[dict | list | str | None] = mapped_column(JSON, nullable=True)


class Admin(Base):
    __tablename__ = "admins"
    id: Mapped[int] = mapped_column(primary_key=True)
    telegram_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    username: Mapped[str | None] = mapped_column(String(80), nullable=True)
    name: Mapped[str] = mapped_column(String(120), default="")
    notify: Mapped[bool] = mapped_column(Boolean, default=True)       # получать копии заказов
    token_version: Mapped[int] = mapped_column(Integer, default=0)    # +1 = отозвать все сессии


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    product_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    items: Mapped[list | None] = mapped_column(JSON, nullable=True)   # [{product_id, title, price, gift, options}]
    customer: Mapped[dict] = mapped_column(JSON, default=dict)
    text: Mapped[str] = mapped_column(Text, default="")
    price: Mapped[int] = mapped_column(Integer, default=0)
    # draft — нажал «Отправить», но сообщение менеджеру ещё не пришло (бывает, только если подключён бизнес-режим);
    # new → paid → ready → shipped; cancelled — отменён
    status: Mapped[str] = mapped_column(String(12), default="new")
    status_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    note: Mapped[str] = mapped_column(Text, default="")
    promo_code: Mapped[str] = mapped_column(String(40), default="")   # применённый промокод
    discount: Mapped[int] = mapped_column(Integer, default=0)          # скидка по нему, грн
    is_test: Mapped[bool] = mapped_column(Boolean, default=False)      # заказ админа или человека из списка «не считать»


class PromoCode(Base):
    """Промокод. Одноразовые генерирует админка (WG-XXXXX), свои слова (NEWYEAR) — с лимитом и сроком."""
    __tablename__ = "promo_codes"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True, index=True)
    kind: Mapped[str] = mapped_column(String(10), default="percent")   # percent | fixed
    value: Mapped[int] = mapped_column(Integer, default=10)
    single: Mapped[bool] = mapped_column(Boolean, default=False)       # сгенерирован: один раз
    max_uses: Mapped[int | None] = mapped_column(Integer, nullable=True)  # пусто — без лимита
    used_count: Mapped[int] = mapped_column(Integer, default=0)
    expires_at: Mapped[str | None] = mapped_column(String(10), nullable=True)  # YYYY-MM-DD включительно
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    note: Mapped[str] = mapped_column(String(200), default="")
    uses: Mapped[list] = mapped_column(JSON, default=list)             # [{order_id, user, at}]
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class AnEvent(Base):
    """Аналитика: одно действие посетителя. Никаких имён и Telegram-id — только случайный номер посетителя."""
    __tablename__ = "an_events"
    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True)
    ts: Mapped[datetime] = mapped_column(DateTime, index=True)
    vid: Mapped[str] = mapped_column(String(24))          # посетитель (случайный, живёт в телефоне)
    sid: Mapped[str] = mapped_column(String(24))          # визит (одно открытие витрины)
    ev: Mapped[str] = mapped_column(String(16), index=True)
    pid: Mapped[int | None] = mapped_column(Integer, nullable=True)   # товар
    cid: Mapped[int | None] = mapped_column(Integer, nullable=True)   # категория
    val: Mapped[str | None] = mapped_column(String(80), nullable=True)
    n: Mapped[int | None] = mapped_column(Integer, nullable=True)


class AnDaily(Base):
    """Итоги дня — сюда сворачиваются старые события, чтобы база не росла."""
    __tablename__ = "an_daily"
    day: Mapped[str] = mapped_column(String(10), primary_key=True)    # YYYY-MM-DD (Киев)
    visitors: Mapped[int] = mapped_column(Integer, default=0)
    sessions: Mapped[int] = mapped_column(Integer, default=0)
    views: Mapped[int] = mapped_column(Integer, default=0)
    carts: Mapped[int] = mapped_column(Integer, default=0)
    orders: Mapped[int] = mapped_column(Integer, default=0)


class ChannelPost(Base):
    """Пост в канал от имени бота: фото, текст, кнопки. Можно запланировать и потом поправить."""
    __tablename__ = "channel_posts"
    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    product_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    photo_key: Mapped[str] = mapped_column(String(300), default="")   # ключ в хранилище; пусто — пост без фото
    text: Mapped[str] = mapped_column(Text, default="")               # **жирный** превращается в жирный
    buttons: Mapped[list] = mapped_column(JSON, default=list)         # [{kind: product|app|manager|link, text, url?}]
    pin: Mapped[bool] = mapped_column(Boolean, default=False)
    # scheduled — ждёт времени; sent — в канале; error — не ушёл (текст ошибки в error)
    status: Mapped[str] = mapped_column(String(12), default="scheduled")
    send_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)   # UTC
    sent_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    chat_id: Mapped[str] = mapped_column(String(64), default="")
    message_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error: Mapped[str] = mapped_column(Text, default="")
    previews: Mapped[list] = mapped_column(JSON, default=list)       # черновик в личке админов: [[chat_id, message_id], …]
    wait_chat: Mapped[str] = mapped_column(String(32), default="")    # админ, от которого ждём новый текст
    attached: Mapped[bool] = mapped_column(Boolean, default=False)   # пост кента, к которому бот только прикрепил кнопки
