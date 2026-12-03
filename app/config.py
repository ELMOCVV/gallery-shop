import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


BOT_TOKEN = env("BOT_TOKEN")
BOT_USERNAME = env("BOT_USERNAME").lstrip("@")          # можно не задавать — узнаем через getMe
SECRET_KEY = env("SECRET_KEY") or (BOT_TOKEN + "-local-dev-secret")
PUBLIC_URL = env("PUBLIC_URL").rstrip("/")             # https://xxx.up.railway.app
MANAGER_USERNAME = env("MANAGER_USERNAME", "artstudiomanager").lstrip("@")

# Кто может входить в админку: id и/или юзернеймы через запятую
ADMIN_IDS = [int(x) for x in env("ADMIN_IDS").replace(" ", "").split(",") if x.isdigit()]
ADMIN_USERNAMES = [x.lstrip("@").lower() for x in env("ADMIN_USERNAMES", "artstudiomanager").replace(" ", "").split(",") if x]

# База: Railway даёт DATABASE_URL для Postgres, локально — SQLite
DATABASE_URL = env("DATABASE_URL") or f"sqlite:///{BASE_DIR / 'data' / 'shop.db'}"
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

# Хранилище картинок: Railway Bucket (S3) или локальная папка
S3_BUCKET = env("S3_BUCKET") or env("BUCKET")
S3_ENDPOINT = env("S3_ENDPOINT") or env("ENDPOINT")
S3_ACCESS_KEY = env("S3_ACCESS_KEY_ID") or env("ACCESS_KEY_ID")
S3_SECRET_KEY = env("S3_SECRET_ACCESS_KEY") or env("SECRET_ACCESS_KEY")
S3_REGION = env("S3_REGION") or env("REGION") or "auto"
MEDIA_DIR = Path(env("MEDIA_DIR") or (BASE_DIR / "data" / "media"))

DEV_LOGIN = env("DEV_LOGIN") == "1"  # только для локальной проверки: вход без Telegram
