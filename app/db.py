from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from .config import DATABASE_URL, BASE_DIR

if DATABASE_URL.startswith("sqlite"):
    (BASE_DIR / "data").mkdir(exist_ok=True)
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
else:
    # synchronous_commit=off: запись не ждёт сброса журнала на диск. Диск базы на Railway временами
    # «засыпает» на 5–20 с при каждом сбросе, из-за этого любое сохранение в админке висело секундами.
    # Данные не портятся; при внезапном падении базы могут потеряться только последние доли секунды записей.
    engine = create_engine(DATABASE_URL, pool_pre_ping=True, connect_args={"options": "-c synchronous_commit=off"})

SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
