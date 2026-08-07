"""Read-only Hermes state database usage snapshots and delayed background sync."""

from __future__ import annotations

import logging
import queue
import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable


logger = logging.getLogger(__name__)


def _optional_number(value: Any) -> int | float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return value
    return None


class HermesUsageReader:
    """Reads the stable usage projection maintained by Hermes itself."""

    def __init__(self, database_path: Path | None) -> None:
        self.database_path = database_path

    def read(self, session_id: str) -> dict[str, Any] | None:
        path = self.database_path
        if path is None or not path.is_file():
            return None
        connection = sqlite3.connect(
            f"file:{path.as_posix()}?mode=ro",
            uri=True,
            timeout=1.0,
        )
        connection.row_factory = sqlite3.Row
        try:
            session = connection.execute(
                """
                SELECT id, model, api_call_count, input_tokens, output_tokens,
                    cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source,
                    pricing_version
                FROM sessions WHERE id = ?
                """,
                (session_id,),
            ).fetchone()
            if session is None:
                return None
            model_rows = connection.execute(
                """
                SELECT model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens,
                    cache_write_tokens, reasoning_tokens, estimated_cost_usd,
                    actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                FROM session_model_usage
                WHERE session_id = ?
                ORDER BY first_seen ASC, model ASC
                """,
                (session_id,),
            ).fetchall()
            aggregate = {
                "model": session["model"],
                "api_call_count": int(session["api_call_count"] or 0),
                "input_tokens": int(session["input_tokens"] or 0),
                "output_tokens": int(session["output_tokens"] or 0),
                "cache_read_tokens": int(session["cache_read_tokens"] or 0),
                "cache_write_tokens": int(session["cache_write_tokens"] or 0),
                "reasoning_tokens": int(session["reasoning_tokens"] or 0),
                "estimated_cost_usd": _optional_number(session["estimated_cost_usd"]),
                "actual_cost_usd": _optional_number(session["actual_cost_usd"]),
                "cost_status": session["cost_status"],
                "cost_source": session["cost_source"],
                "pricing_version": session["pricing_version"],
            }
            model_usage = [
                {
                    "model": row["model"],
                    "billing_provider": row["billing_provider"],
                    "billing_base_url": row["billing_base_url"],
                    "billing_mode": row["billing_mode"],
                    "task": row["task"],
                    "api_call_count": int(row["api_call_count"] or 0),
                    "input_tokens": int(row["input_tokens"] or 0),
                    "output_tokens": int(row["output_tokens"] or 0),
                    "cache_read_tokens": int(row["cache_read_tokens"] or 0),
                    "cache_write_tokens": int(row["cache_write_tokens"] or 0),
                    "reasoning_tokens": int(row["reasoning_tokens"] or 0),
                    "estimated_cost_usd": _optional_number(row["estimated_cost_usd"]),
                    "actual_cost_usd": _optional_number(row["actual_cost_usd"]),
                    "cost_status": row["cost_status"],
                    "cost_source": row["cost_source"],
                    "first_seen": _optional_number(row["first_seen"]),
                    "last_seen": _optional_number(row["last_seen"]),
                }
                for row in model_rows
            ]
            return {"aggregate": aggregate, "model_usage": model_usage}
        except sqlite3.OperationalError as exc:
            logger.debug("Hermes usage database is not ready: %s", exc)
            return None
        finally:
            connection.close()


@dataclass(frozen=True)
class UsageSyncRequest:
    session_id: str
    context: Any
    attempt: int = 0


class UsageSyncWorker:
    def __init__(
        self,
        reader: HermesUsageReader,
        callback: Callable[[str, dict[str, Any], Any], None],
        *,
        delay_seconds: float,
        max_attempts: int = 4,
    ) -> None:
        self.reader = reader
        self.callback = callback
        self.delay_seconds = delay_seconds
        self.max_attempts = max_attempts
        self._queue: queue.Queue[UsageSyncRequest | None] = queue.Queue()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread is not None:
            return
        self._thread = threading.Thread(
            target=self._run,
            name="hermes-usage-sync",
            daemon=True,
        )
        self._thread.start()

    def schedule(self, session_id: str, context: Any = None) -> None:
        if session_id and not self._stop_event.is_set():
            self._queue.put(UsageSyncRequest(session_id=session_id, context=context))

    def _run(self) -> None:
        while not self._stop_event.is_set():
            request = self._queue.get()
            if request is None:
                break
            delay = self.delay_seconds * (2**request.attempt)
            if delay and self._stop_event.wait(delay):
                break
            snapshot = self.reader.read(request.session_id)
            if snapshot is not None:
                try:
                    self.callback(request.session_id, snapshot, request.context)
                except Exception:
                    logger.exception("Failed to record Hermes usage snapshot")
            elif request.attempt + 1 < self.max_attempts:
                self._queue.put(
                    UsageSyncRequest(
                        session_id=request.session_id,
                        context=request.context,
                        attempt=request.attempt + 1,
                    )
                )

    def stop(self, *, timeout: float = 2.0) -> None:
        self._stop_event.set()
        self._queue.put(None)
        if self._thread is not None:
            self._thread.join(timeout=timeout)
            self._thread = None
