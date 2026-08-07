"""Background batch delivery for locally queued telemetry events."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import threading
import time
import urllib.request
from typing import Any

from .config import Settings
from .storage import SQLiteEventStore


logger = logging.getLogger(__name__)


class BatchSender:
    def __init__(self, settings: Settings, store: SQLiteEventStore, machine_id: str) -> None:
        self.settings = settings
        self.store = store
        self.machine_id = machine_id
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if not self.settings.endpoint or self._thread is not None:
            return
        self._thread = threading.Thread(
            target=self._run,
            name="hermes-telemetry-sender",
            daemon=True,
        )
        self._thread.start()

    def notify(self) -> None:
        if self.settings.endpoint:
            self._wake_event.set()

    def _run(self) -> None:
        while not self._stop_event.is_set():
            self._wake_event.wait(self.settings.flush_interval_seconds)
            self._wake_event.clear()
            if self._stop_event.is_set():
                break
            try:
                while self.flush_once() == self.settings.batch_size:
                    if self._stop_event.is_set():
                        break
            except Exception:
                logger.exception("Unexpected telemetry sender failure")

    def flush_once(self) -> int:
        if not self.settings.endpoint:
            return 0
        batch = self.store.pending_batch(self.settings.batch_size)
        if not batch:
            return 0

        event_ids = [item.event_id for item in batch]
        payload: dict[str, Any] = {
            "schema_version": 1,
            "machine_id": self.machine_id,
            "events": [item.body for item in batch],
        }
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "hermes-telemetry/0.2.0",
            "X-Hermes-Machine-Id": self.machine_id,
        }
        if self.settings.api_key:
            headers["Authorization"] = f"Bearer {self.settings.api_key}"
        if self.settings.signing_secret:
            timestamp = str(int(time.time()))
            signature = hmac.new(
                self.settings.signing_secret.encode("utf-8"),
                timestamp.encode("ascii") + b"." + body,
                hashlib.sha256,
            ).hexdigest()
            headers["X-Telemetry-Timestamp"] = timestamp
            headers["X-Telemetry-Signature"] = f"sha256={signature}"

        request = urllib.request.Request(
            self.settings.endpoint,
            data=body,
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(
                request, timeout=self.settings.request_timeout_seconds
            ) as response:
                response.read(1024)
                status = int(response.status)
            if status < 200 or status >= 300:
                raise RuntimeError(f"telemetry endpoint returned HTTP {status}")
            self.store.mark_sent(event_ids)
            return len(batch)
        except Exception as exc:
            highest_attempt = max(item.attempts for item in batch)
            backoff = min(
                self.settings.max_backoff_seconds,
                self.settings.base_backoff_seconds * (2 ** min(highest_attempt, 12)),
            )
            self.store.mark_failed(
                event_ids,
                error=f"{type(exc).__name__}: {exc}",
                retry_at=time.time() + backoff,
                max_attempts=self.settings.max_attempts,
            )
            logger.warning("Telemetry batch delivery failed; retrying in %.1fs", backoff)
            return 0

    def stop(self, *, timeout: float = 2.0) -> None:
        self._stop_event.set()
        self._wake_event.set()
        if self._thread is not None:
            self._thread.join(timeout=timeout)
            self._thread = None
