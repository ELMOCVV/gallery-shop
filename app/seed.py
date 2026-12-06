"""Первичное наполнение: тестовые рамки, типы (Холст / Постер), категории и пара демо-товаров.
Запускается один раз — если в базе ещё нет ни одного типа товара."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import images, storage
from .config import ADMIN_IDS, ADMIN_USERNAMES
from .models import Admin, Category, Frame, Option, OptionValue, Product, ProductType, Promo


def ensure_admins(db: Session):
    """Админы из переменных добавляются ТОЛЬКО в пустую базу. Дальше список ведётся в админке —
    иначе удалённый админ возвращался бы после каждого перезапуска."""
    if db.scalar(select(Admin.id).limit(1)):
        return
    for i in ADMIN_IDS:
        db.add(Admin(telegram_id=i, name=f"id {i}"))
    for u in ADMIN_USERNAMES:
        db.add(Admin(username=u, name="@" + u))
    db.commit()


def _texture(kind):
    return storage.put(f"textures/test_{kind}.jpg", images.make_texture(kind))


def seed(db: Session):
    ensure_admins(db)
    if db.scalar(select(ProductType.id).limit(1)):
        return

    # ---- рамки (тестовые, потом заменим на настоящую рамку друга) ----
    f_black = Frame(name="Чёрная деревянная", kind="texture", texture_key=_texture("black_wood"),
                    color="#161514", width_cm=2.2, glass=True, sort=1)   # при старте заменяется настоящей (main.use_real_black_frame)
    f_white = Frame(name="Белая деревянная", kind="texture", texture_key=_texture("white_wood"),
                    color="#ece9e2", width_cm=2.2, glass=True, sort=2)
    f_gold = Frame(name="Багет золото", kind="texture", texture_key=_texture("gold"),
                   color="#b8913f", width_cm=6.0, sort=3)
    f_oak = Frame(name="Багет дуб", kind="texture", texture_key=_texture("oak"),
                  color="#9a6a3c", width_cm=5.0, sort=4)
    db.add_all([f_black, f_white, f_gold, f_oak])
    db.flush()

    # ---- Холст ----
    canvas = ProductType(name="Холст", base="canvas", sort=1,
                         description="Печать на холсте, натянутом на деревянный подрамник.")
    poster = ProductType(name="Постер", base="poster", sort=2,
                         description="Печать на плотной бумаге в деревянной раме под оргстеклом (акрил).")
    db.add_all([canvas, poster])
    db.flush()

    def opt(t, name, kind, affects, sort, visible_if=None):
        o = Option(type_id=t.id, name=name, kind=kind, affects_price=affects, sort=sort, visible_if_value_id=visible_if)
        db.add(o)
        db.flush()
        return o

    def val(o, name, sort, **kw):
        v = OptionValue(option_id=o.id, name=name, sort=sort, **kw)
        db.add(v)
        db.flush()
        return v

    c_size = opt(canvas, "Размер", "size", True, 1)
    cs = [val(c_size, n, i, width_cm=w, height_cm=h) for i, (n, w, h) in
          enumerate([("40×30", 40, 30), ("55×65", 65, 55), ("70×50", 70, 50), ("90×60", 90, 60)])]
    c_ver = opt(canvas, "Версия", "choice", True, 2)
    v_std = val(c_ver, "Стандарт", 1, description="Холст натянут на деревянный подрамник, без багетной рамки. Бюджетный вариант.")
    v_prem = val(c_ver, "Премиум", 2, description=(
        "Печать с повышенным DPI, натуральный хлопковый холст с матовым защитным лаком "
        "и деревянная багетная рамка на выбор."))
    c_frame = opt(canvas, "Багет", "frame", False, 3, visible_if=v_prem.id)
    cf = [val(c_frame, f.name, i, frame_id=f.id) for i, f in enumerate([f_gold, f_oak, f_black])]

    # ---- Постер ----
    p_size = opt(poster, "Размер", "size", True, 1)
    ps = [val(p_size, n, i, width_cm=w, height_cm=h) for i, (n, w, h) in
          enumerate([("40×30", 40, 30), ("50×40", 50, 40), ("70×50", 70, 50)])]
    p_frame = opt(poster, "Рамка", "frame", False, 2)
    pf = [val(p_frame, f.name.replace(" деревянная", ""), i, frame_id=f.id) for i, f in enumerate([f_black, f_white])]

    # ---- категории ----
    films = Category(name="Фильмы", sort=1)
    series = Category(name="Сериалы", sort=2)
    db.add_all([films, series])
    db.flush()
    crime = Category(name="Криминал", parent_id=films.id, sort=1)
    sport = Category(name="Спорт", parent_id=films.id, sort=2)
    db.add_all([crime, sport, Category(name="Постеры", sort=3)])
    db.flush()

    # ---- демо-товары (абстрактные картинки, чтобы было что смотреть) ----
    demos = [
        ("Тестовая картина №1", canvas, crime, (1400, 1000), ["Хит"]),
        ("Тестовая картина №2", canvas, series, (1000, 1200), ["Новинка"]),
        ("Тестовая картина №3", canvas, sport, (1500, 1000), []),
        ("Тестовый постер №1", poster, crime, (1400, 1000), []),
        ("Тестовый постер №2", poster, series, (1000, 1400), ["Хит"]),
    ]
    for i, (title, t, cat, (w, h), badges) in enumerate(demos):
        img = images.process_artwork(images.make_demo_art(i, w, h))
        if t is canvas:
            sizes = [cs[0], cs[2]] if i != 1 else [cs[1], cs[3]]
            enabled = [s.id for s in sizes] + [v_std.id, v_prem.id] + [f.id for f in cf]
            prices = {}
            for s in sizes:
                base = 1100 if s is cs[0] else 1500 if s in (cs[1], cs[2]) else 2100
                prices["-".join(sorted([str(s.id), str(v_std.id)], key=int))] = base
                prices["-".join(sorted([str(s.id), str(v_prem.id)], key=int))] = base * 2
        else:
            sizes = [ps[1], ps[2]]
            enabled = [s.id for s in sizes] + [f.id for f in pf]
            prices = {str(ps[1].id): 1800, str(ps[2].id): 2200}
        db.add(Product(title=title, type_id=t.id, category_id=cat.id, badges=badges, sort=i,
                       enabled_values=enabled, prices=prices,
                       description="Демо-товар для проверки витрины. Удалите его, когда добавите настоящие картины.",
                       **img))

    db.add(Promo(title="Акция 1+1", text="Вторая картина — в подарок. Подробности у менеджера.",
                 link_type="category", link_value=str(films.id), sort=1))
    db.commit()
