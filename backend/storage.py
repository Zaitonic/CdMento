import asyncio
import base64
import hashlib
import inspect
import os
from pathlib import Path


class StorageUnavailable(RuntimeError):
    """Persistent upload storage is missing or could not be reached."""


def _blob_api():
    """Return the blocking Vercel Blob functions.

    vercel-blob 0.5 moved the async calls to the package root and kept the
    blocking calls under ``vercel.blob.sync``. Older releases only exposed the
    blocking functions at the root. Accept both so uploads keep working across
    the supported version range.
    """
    try:
        from vercel.blob import sync

        if all(
            hasattr(sync, name) for name in ("put_blob", "get_blob", "delete_blob")
        ):
            return sync
    except ImportError:
        pass
    from vercel import blob

    return blob


def _blob_call(name, *args, **kwargs):
    result = getattr(_blob_api(), name)(*args, **kwargs)
    if inspect.isawaitable(result):
        return asyncio.run(result)
    return result


class FileStorage:
    def __init__(
        self, directory: Path, bucket=None, use_vercel_blob=False, repository=None
    ):
        self.root = (directory / "uploads").resolve()
        self.vercel = os.getenv("VERCEL") == "1"
        if not bucket and not use_vercel_blob and not repository and not self.vercel:
            self.root.mkdir(parents=True, exist_ok=True)
        self.bucket = bucket
        self.use_vercel_blob = use_vercel_blob
        self.repository = repository

    def _require_persistent_storage(self):
        if (
            self.vercel
            and not self.bucket
            and not self.use_vercel_blob
            and not self.repository
        ):
            raise StorageUnavailable(
                "Persistent file storage is unavailable. Configure Firebase Storage or Vercel Blob for this deployment."
            )

    def _repository_location(self, key):
        parts = key.split("/")
        if len(parts) < 3 or parts[0] not in ("tmp", "users"):
            raise StorageUnavailable("Persistent file storage is unavailable.")
        return parts[1], hashlib.sha256(key.encode()).hexdigest()

    def local_path(self, key):
        path = (self.root / key).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError("Invalid storage key")
        return path

    def _put_repository(self, key, data):
        owner, identifier = self._repository_location(key)
        self.repository.put(
            owner,
            "file_payloads",
            {
                "id": identifier,
                "key": key,
                "data": base64.b64encode(data).decode("ascii"),
            },
        )

    def _get_repository(self, key):
        owner, identifier = self._repository_location(key)
        payload = self.repository.get(owner, "file_payloads", identifier)
        if not payload or payload.get("key") != key:
            raise FileNotFoundError(key)
        return base64.b64decode(payload["data"], validate=True)

    def _delete_repository(self, key):
        owner, identifier = self._repository_location(key)
        self.repository.delete(owner, "file_payloads", identifier)

    def put(self, key, data, content_type="application/octet-stream"):
        self._require_persistent_storage()
        try:
            if self.bucket:
                try:
                    self.bucket.blob(key).upload_from_string(
                        data, content_type=content_type
                    )
                    return
                except Exception:
                    if not self.repository:
                        raise
                    self._put_repository(key, data)
                    return
            if self.use_vercel_blob:
                try:
                    _blob_call(
                        "put_blob",
                        key,
                        data,
                        access="private",
                        content_type=content_type,
                        allow_overwrite=True,
                    )
                    return
                except Exception:
                    if not self.repository:
                        raise
                    self._put_repository(key, data)
                    return
            if self.repository:
                self._put_repository(key, data)
            else:
                path = self.local_path(key)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
        except StorageUnavailable:
            raise
        except Exception as error:
            if type(error).__name__ == "ResourceExhausted":
                raise
            raise StorageUnavailable(
                "Persistent file storage is unavailable. Check Firebase Storage or Vercel Blob configuration."
            ) from None

    def get(self, key):
        self._require_persistent_storage()
        try:
            if self.bucket:
                try:
                    return self.bucket.blob(key).download_as_bytes()
                except Exception:
                    if not self.repository:
                        raise
                    return self._get_repository(key)
            if self.use_vercel_blob:
                try:
                    return _blob_call("get_blob", key, access="private").body
                except Exception:
                    if not self.repository:
                        raise
                    return self._get_repository(key)
            if self.repository:
                return self._get_repository(key)
            return self.local_path(key).read_bytes()
        except FileNotFoundError:
            raise
        except StorageUnavailable:
            raise
        except Exception as error:
            if type(error).__name__ == "ResourceExhausted":
                raise
            raise StorageUnavailable(
                "Persistent file storage is unavailable. Check Firebase Storage or Vercel Blob configuration."
            ) from None

    def delete(self, key):
        self._require_persistent_storage()
        try:
            if self.bucket:
                try:
                    blob = self.bucket.blob(key)
                    if blob.exists():
                        blob.delete()
                except Exception:
                    if not self.repository:
                        raise
            elif self.use_vercel_blob:
                try:
                    _blob_call("delete_blob", key)
                except Exception:
                    if not self.repository:
                        raise
            if self.repository:
                self._delete_repository(key)
            elif not self.bucket and not self.use_vercel_blob:
                self.local_path(key).unlink(missing_ok=True)
        except StorageUnavailable:
            raise
        except Exception as error:
            if type(error).__name__ == "ResourceExhausted":
                raise
            raise StorageUnavailable(
                "Persistent file storage is unavailable. Check Firebase Storage or Vercel Blob configuration."
            ) from None
