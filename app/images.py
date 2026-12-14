"""Обработка загруженных картинок и генерация тестовых текстур рамок."""
import io
import uuid

import numpy as np
from PIL import ImageDraw, ImageFont
from PIL import Image, ImageOps

from . import storage

Image.MAX_IMAGE_PIXELS = 80_000_000   # защита от «картинок-бомб» огромного разрешения
MAX_ORIG = 3000
LARGE = 1600
THUMB = 600


def _to_rgb(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        bg = Image.new("RGB", img.size, (255, 255, 255))
        bg.paste(img, mask=img.split()[-1])
        return bg
    return img.convert("RGB")


def _jpeg(img: Image.Image, quality=86) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality, optimize=True, progressive=True)
    return buf.getvalue()


def _resized(img: Image.Image, max_side: int) -> Image.Image:
    img = img.copy()
    img.thumbnail((max_side, max_side), Image.LANCZOS)
    return img


def process_artwork(data: bytes, folder: str = "products") -> dict:
    """Картина: сохраняем исходник (до 3000px), большую версию для конфигуратора и превью для сетки.
    Большая и превью — с водяным знаком."""
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img)
    rgb = _to_rgb(img)
    base = f"{folder}/{uuid.uuid4().hex}"
    orig = _resized(rgb, MAX_ORIG)
    return {
        "image_key": storage.put(f"{base}/orig.jpg", _jpeg(orig, 92)),
        # исходник остаётся чистым и никому не отдаётся; на витрину — только с водяным знаком
        "large_key": storage.put(f"{base}/large.jpg", _jpeg(watermark(_resized(rgb, LARGE)))),
        "thumb_key": storage.put(f"{base}/thumb.jpg", _jpeg(watermark(_resized(rgb, THUMB)), 82)),
        "image_w": orig.width,
        "image_h": orig.height,
    }


def process_simple(data: bytes, folder: str, max_side: int = 1600, keep_png: bool = False) -> dict:
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
    img = _resized(img, max_side)
    base = f"{folder}/{uuid.uuid4().hex}"
    if keep_png:
        buf = io.BytesIO()
        img.convert("RGBA").save(buf, "PNG", optimize=True)
        key = storage.put(f"{base}.png", buf.getvalue())
    else:
        key = storage.put(f"{base}.jpg", _jpeg(_to_rgb(img)))
    thumb = storage.put(f"{base}_t.jpg", _jpeg(_resized(_to_rgb(img), 400), 80))
    return {"key": key, "thumb": thumb, "w": img.width, "h": img.height}


def process_avatar(data: bytes) -> dict:
    """Аватарка магазина: квадрат по центру, 400px."""
    img = _to_rgb(ImageOps.exif_transpose(Image.open(io.BytesIO(data))))
    side = min(img.size)
    img = img.crop(((img.width - side) // 2, (img.height - side) // 2,
                    (img.width - side) // 2 + side, (img.height - side) // 2 + side)).resize((400, 400), Image.LANCZOS)
    key = storage.put(f"avatars/{uuid.uuid4().hex}.jpg", _jpeg(img, 88))
    return {"key": key, "thumb": key, "w": 400, "h": 400}


def frame_border(img: Image.Image) -> int:
    """Толщина рамки на фото: от внешнего края рамки до прозрачного окна (максимум по 4 сторонам).
    Полупрозрачную кромку снаружи пропускаем — сначала ищем саму рамку, потом окно."""
    a = np.array(img.convert("RGBA"))[..., 3]
    h, w = a.shape
    cy, cx = h // 2, w // 2

    def side(line):
        solid = np.where(line > 128)[0]
        if not len(solid):
            return 0
        start = solid[0]
        hole = np.where(line[start:] < 10)[0]
        return int(start + hole[0]) if len(hole) else 0

    sides = [side(a[cy, :]), side(a[cy, ::-1]), side(a[:, cx]), side(a[::-1, cx])]
    if min(sides) == 0:
        raise ValueError("no transparent window")
    return int(max(sides))


def process_frame_photo(data: bytes) -> dict:
    """Фото рамки спереди с прозрачным окном (PNG). Храним как PNG + толщину рамки."""
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGBA")
    img = _resized(img, 1600)
    border = frame_border(img)
    buf = io.BytesIO()
    img.save(buf, "WEBP", quality=92, method=6, alpha_quality=100)   # в ~5 раз легче PNG, качество то же
    key = storage.put(f"frames/{uuid.uuid4().hex}.webp", buf.getvalue())
    return {"key": key, "thumb": key, "w": img.width, "h": img.height, "slice_px": border}


# ---------- тестовые текстуры рамок ----------
# Текстура — горизонтальная полоса: по длине идёт волокно, по высоте — профиль рамки
# (верх полосы = внешний край, низ = край у картины).

def _wood_grain(w, h, base, dark, seed, waviness=1.0):
    rng = np.random.default_rng(seed)
    x = np.linspace(0, 1, w)[None, :]
    y = np.linspace(0, 1, h)[:, None]
    noise = rng.normal(0, 1, (h, 1)).cumsum(axis=0)
    noise = (noise - noise.min()) / (np.ptp(noise) + 1e-6)
    rings = np.sin((y * 38 + noise * 6 + np.sin(x * 9 * waviness) * 0.6) * np.pi)
    fine = rng.normal(0, 1, (h, w)) * 0.08
    streak = np.sin(x * 220 + y * 3) * 0.03
    t = np.clip(0.5 + rings * 0.35 + fine + streak, 0, 1)[..., None]
    col = np.array(base)[None, None, :] * (1 - t) + np.array(dark)[None, None, :] * t
    return col


def _profile(h, stops):
    """Объём профиля: множитель яркости по высоте полосы."""
    y = np.linspace(0, 1, h)
    xs, vs = zip(*stops)
    return np.interp(y, xs, vs)[:, None, None]


def make_texture(kind: str) -> bytes:
    w, h = 1024, 128
    if kind == "black_wood":
        col = _wood_grain(w, h, (38, 34, 32), (14, 13, 12), 1)
        prof = _profile(h, [(0, 0.75), (0.08, 1.25), (0.5, 1.0), (0.9, 0.85), (1, 0.6)])
    elif kind == "white_wood":
        col = _wood_grain(w, h, (238, 235, 228), (214, 209, 198), 2)
        prof = _profile(h, [(0, 0.86), (0.08, 1.04), (0.5, 1.0), (0.9, 0.94), (1, 0.82)])
    elif kind == "oak":
        col = _wood_grain(w, h, (176, 124, 74), (104, 64, 32), 3)
        prof = _profile(h, [(0, 0.7), (0.12, 1.15), (0.35, 0.95), (0.55, 1.1), (0.8, 0.8), (0.9, 1.05), (1, 0.6)])
    else:  # gold — классический багет
        y = np.linspace(0, 1, h)[:, None]
        x = np.linspace(0, 1, w)[None, :]
        rng = np.random.default_rng(4)
        ornament = (np.sin(x * w / 9) * np.sin(y * 30)) * ((y > 0.22) & (y < 0.5))
        bead = np.sin(x * w / 4.5) * ((y > 0.78) & (y < 0.88))
        t = np.clip(0.55 + ornament * 0.25 + bead * 0.2 + rng.normal(0, 0.04, (h, w)), 0, 1)[..., None]
        col = np.array((205, 160, 72))[None, None, :] * t + np.array((92, 64, 22))[None, None, :] * (1 - t)
        prof = _profile(h, [(0, 0.55), (0.1, 1.3), (0.2, 0.8), (0.35, 1.2), (0.5, 0.75), (0.62, 1.25),
                            (0.75, 0.7), (0.83, 1.2), (0.92, 0.6), (1, 0.45)])
    arr = np.clip(col * prof, 0, 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr, "RGB").save(buf, "JPEG", quality=90)
    return buf.getvalue()


def make_demo_art(seed: int, w: int, h: int) -> bytes:
    """Абстрактная «картина» для тестовых товаров."""
    rng = np.random.default_rng(seed)
    y = np.linspace(0, 1, h)[:, None]
    x = np.linspace(0, 1, w)[None, :]
    palettes = [
        [(20, 24, 48), (196, 92, 58), (240, 196, 120)],
        [(14, 40, 38), (64, 140, 120), (232, 220, 180)],
        [(40, 16, 22), (150, 40, 48), (230, 180, 140)],
        [(16, 18, 22), (90, 96, 110), (220, 220, 214)],
        [(30, 22, 60), (120, 70, 160), (250, 190, 200)],
    ]
    p = [np.array(c, float) for c in palettes[seed % len(palettes)]]
    t = np.clip(y + np.sin(x * (3 + seed % 4) + seed) * 0.12, 0, 1)[..., None]
    img = p[0] * (1 - t) + p[1] * t
    for _ in range(4):  # «солнце» и пятна
        cx, cy, r = rng.uniform(0.2, 0.8), rng.uniform(0.15, 0.6), rng.uniform(0.06, 0.2)
        d = np.sqrt((x - cx) ** 2 * (w / h) ** 2 + (y - cy) ** 2)
        a = np.clip(1 - d / r, 0, 1)[..., None] ** 1.5
        img = img * (1 - a * 0.85) + p[2] * a * 0.85
    hills = (y > 0.62 + np.sin(x * 7 + seed) * 0.06)[..., None]
    img = np.where(hills, img * 0.35 + p[0] * 0.5, img)
    img += rng.normal(0, 5, img.shape)
    buf = io.BytesIO()
    Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), "RGB").save(buf, "PNG")
    return buf.getvalue()


def watermark(img: Image.Image, text: str = "WOOPIKSE GALLERY") -> Image.Image:
    """Едва заметный водяной знак наискосок по всей картине: смотреть не мешает,
    но скачанная картинка остаётся подписанной. Шрифт встроен в Pillow — работает на любом сервере."""
    img = img.convert("RGB")
    W, H = img.size
    size = max(12, int(min(W, H) * 0.042))
    font = ImageFont.load_default(size)
    D = int((W ** 2 + H ** 2) ** 0.5) + size * 4
    layer = Image.new("RGBA", (D, D), (0, 0, 0, 0))
    dr = ImageDraw.Draw(layer)
    tw = dr.textlength(text, font=font)
    step_x, step_y = int(tw + size * 3), int(size * 5.2)
    for row, y in enumerate(range(0, D, step_y)):
        off = (row % 2) * step_x // 2
        for x in range(-step_x, D, step_x):
            dr.text((x + off, y), text, font=font, fill=(255, 255, 255, 52),
                    stroke_width=max(1, size // 16), stroke_fill=(0, 0, 0, 26))
    layer = layer.rotate(28, resample=Image.BICUBIC)
    l, t = (D - W) // 2, (D - H) // 2
    layer = layer.crop((l, t, l + W, t + H))
    out = img.convert("RGBA")
    out.alpha_composite(layer)
    return out.convert("RGB")


def rewatermark(orig_key: str, folder: str = "products") -> dict | None:
    """Новые большая версия и превью с водяным знаком из чистого исходника (для уже загруженных картин)."""
    got = storage.get(orig_key)
    if not got:
        return None
    rgb = _to_rgb(ImageOps.exif_transpose(Image.open(io.BytesIO(got[0]))))
    base = f"{folder}/{uuid.uuid4().hex}"
    return {
        "large_key": storage.put(f"{base}/large.jpg", _jpeg(watermark(_resized(rgb, LARGE)))),
        "thumb_key": storage.put(f"{base}/thumb.jpg", _jpeg(watermark(_resized(rgb, THUMB)), 82)),
    }


def recolor_frame_white(data: bytes) -> str:
    """Рамка-фото (PNG/WEBP с прозрачным окном) → та же рамка в белом: светотень сохраняем, цвет — тёплый белый."""
    img = Image.open(io.BytesIO(data)).convert("RGBA")
    a = np.asarray(img).astype(np.float32)
    alpha = a[..., 3]
    lum = a[..., :3].mean(axis=2)
    m = alpha > 0
    mean = float(lum[m].mean()) if m.any() else 40.0
    shade = np.clip(lum - mean, -60, 120)                       # объём профиля: тени и блики чёрной рамки
    base = np.array([238, 235, 229], np.float32)
    rgb = np.clip(base[None, None, :] + shade[..., None] * 0.55, 0, 255)
    out = Image.fromarray(np.dstack([rgb, alpha]).astype(np.uint8), "RGBA")
    buf = io.BytesIO()
    out.save(buf, "WEBP", quality=92, method=6, alpha_quality=100)
    return storage.put(f"frames/{uuid.uuid4().hex}.webp", buf.getvalue())
