"""Хранилище файлов: Railway Bucket (S3-совместимый) или локальная папка."""
import mimetypes

from .config import MEDIA_DIR, S3_ACCESS_KEY, S3_BUCKET, S3_ENDPOINT, S3_REGION, S3_SECRET_KEY

_s3 = None
if S3_BUCKET and S3_ENDPOINT:
    import boto3

    _s3 = boto3.client(
        "s3",
        endpoint_url=S3_ENDPOINT,
        aws_access_key_id=S3_ACCESS_KEY,
        aws_secret_access_key=S3_SECRET_KEY,
        region_name=S3_REGION,
    )


def _ctype(key: str) -> str:
    return mimetypes.guess_type(key)[0] or "application/octet-stream"


def put(key: str, data: bytes) -> str:
    if _s3:
        _s3.put_object(Bucket=S3_BUCKET, Key=key, Body=data, ContentType=_ctype(key))
    else:
        path = MEDIA_DIR / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return key


def get(key: str) -> tuple[bytes, str] | None:
    try:
        if _s3:
            obj = _s3.get_object(Bucket=S3_BUCKET, Key=key)
            return obj["Body"].read(), _ctype(key)
        path = (MEDIA_DIR / key).resolve()
        if MEDIA_DIR.resolve() not in path.parents or not path.is_file():
            return None
        return path.read_bytes(), _ctype(key)
    except Exception:
        return None


def delete(key: str | None) -> None:
    if not key:
        return
    try:
        if _s3:
            _s3.delete_object(Bucket=S3_BUCKET, Key=key)
        else:
            (MEDIA_DIR / key).unlink(missing_ok=True)
    except Exception:
        pass
