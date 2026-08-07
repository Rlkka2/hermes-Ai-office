"""SQLite-backed durable event queue with a human-readable JSONL mirror."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class QueuedEvent:
    event_id: str
    body: dict[str, Any]
    attempts: int


class SQLiteEventStore:
    def __init__(
        self,
        database_path: Path,
        *,
        max_queue_rows: int,
        jsonl_path: Path | None = None,
        jsonl_max_bytes: int = 50_000_000,
        jsonl_backup_count: int = 5,
    ) -> None:
        database_path.parent.mkdir(parents=True, exist_ok=True)
        self.database_path = database_path
        self.jsonl_path = jsonl_path
        self.jsonl_max_bytes = jsonl_max_bytes
        self.jsonl_backup_count = jsonl_backup_count
        self.max_queue_rows = max_queue_rows
        self._lock = threading.RLock()
        self._closed = False
        self._connection = sqlite3.connect(
            str(database_path),
            timeout=10,
            check_same_thread=False,
        )
        self._connection.row_factory = sqlite3.Row
        with self._lock:
            self._connection.execute("PRAGMA journal_mode=WAL")
            self._connection.execute("PRAGMA synchronous=NORMAL")
            self._connection.execute("PRAGMA busy_timeout=5000")
            self._create_schema()

    def _create_schema(self) -> None:
        self._connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS events (
                event_id TEXT PRIMARY KEY,
                body TEXT NOT NULL,
                state TEXT NOT NULL DEFAULT 'pending'
                    CHECK (state IN ('pending', 'dead')),
                attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt_at REAL NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_events_delivery
                ON events(state, next_attempt_at, created_at);

            CREATE TABLE IF NOT EXISTS metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        self._connection.commit()

    def enqueue(self, event: dict[str, Any]) -> bool:
        event_id = str(event["event_id"])
        body = json.dumps(event, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        with self._lock:
            self._ensure_open()
            cursor = self._connection.execute(
                """
                INSERT OR IGNORE INTO events(event_id, body, created_at)
                VALUES (?, ?, ?)
                """,
                (event_id, body, time.time()),
            )
            inserted = cursor.rowcount == 1
            if inserted:
                self._trim_locked()
            self._connection.commit()
            if inserted and self.jsonl_path is not None:
                self.jsonl_path.parent.mkdir(parents=True, exist_ok=True)
                self._rotate_jsonl_locked(len(body.encode("utf-8")) + 1)
                with self.jsonl_path.open("a", encoding="utf-8", newline="\n") as handle:
                    handle.write(body + "\n")
            return inserted

    def _rotate_jsonl_locked(self, incoming_bytes: int) -> None:
        if self.jsonl_path is None or not self.jsonl_path.exists():
            return
        if self.jsonl_path.stat().st_size + incoming_bytes <= self.jsonl_max_bytes:
            return
        oldest = self.jsonl_path.with_name(
            f"{self.jsonl_path.name}.{self.jsonl_backup_count}"
        )
        if oldest.exists():
            oldest.unlink()
        for index in range(self.jsonl_backup_count - 1, 0, -1):
            source = self.jsonl_path.with_name(f"{self.jsonl_path.name}.{index}")
            if source.exists():
                source.replace(self.jsonl_path.with_name(f"{self.jsonl_path.name}.{index + 1}"))
        self.jsonl_path.replace(self.jsonl_path.with_name(f"{self.jsonl_path.name}.1"))

    def _trim_locked(self) -> None:
        row = self._connection.execute("SELECT COUNT(*) AS count FROM events").fetchone()
        over_limit = int(row["count"]) - self.max_queue_rows
        if over_limit <= 0:
            return
        self._connection.execute(
            """
            DELETE FROM events
            WHERE event_id IN (
                SELECT event_id FROM events
                ORDER BY CASE state WHEN 'dead' THEN 0 ELSE 1 END, created_at ASC
                LIMIT ?
            )
            """,
            (over_limit,),
        )
        current = self._connection.execute(
            "SELECT value FROM metadata WHERE key = 'dropped_events'"
        ).fetchone()
        dropped = (int(current["value"]) if current else 0) + over_limit
        self._connection.execute(
            """
            INSERT INTO metadata(key, value) VALUES ('dropped_events', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (str(dropped),),
        )

    def pending_batch(self, limit: int, *, now: float | None = None) -> list[QueuedEvent]:
        timestamp = time.time() if now is None else now
        with self._lock:
            self._ensure_open()
            rows = self._connection.execute(
                """
                SELECT event_id, body, attempts
                FROM events
                WHERE state = 'pending' AND next_attempt_at <= ?
                ORDER BY created_at ASC
                LIMIT ?
                """,
                (timestamp, limit),
            ).fetchall()
        return [
            QueuedEvent(
                event_id=str(row["event_id"]),
                body=json.loads(row["body"]),
                attempts=int(row["attempts"]),
            )
            for row in rows
        ]

    def mark_sent(self, event_ids: list[str]) -> None:
        if not event_ids:
            return
        placeholders = ",".join("?" for _ in event_ids)
        with self._lock:
            self._ensure_open()
            self._connection.execute(
                f"DELETE FROM events WHERE event_id IN ({placeholders})", event_ids
            )
            self._connection.commit()

    def mark_failed(
        self,
        event_ids: list[str],
        *,
        error: str,
        retry_at: float,
        max_attempts: int,
    ) -> None:
        if not event_ids:
            return
        placeholders = ",".join("?" for _ in event_ids)
        parameters: list[Any] = [max_attempts, retry_at, error[:2000], *event_ids]
        with self._lock:
            self._ensure_open()
            self._connection.execute(
                f"""
                UPDATE events
                SET attempts = attempts + 1,
                    state = CASE WHEN attempts + 1 >= ? THEN 'dead' ELSE 'pending' END,
                    next_attempt_at = ?,
                    last_error = ?
                WHERE event_id IN ({placeholders})
                """,
                parameters,
            )
            self._connection.commit()

    def get_or_create_metadata(self, key: str, default: str) -> str:
        with self._lock:
            self._ensure_open()
            row = self._connection.execute(
                "SELECT value FROM metadata WHERE key = ?", (key,)
            ).fetchone()
            if row:
                return str(row["value"])
            self._connection.execute(
                "INSERT INTO metadata(key, value) VALUES (?, ?)", (key, default)
            )
            self._connection.commit()
            return default

    def stats(self) -> dict[str, int]:
        with self._lock:
            self._ensure_open()
            counts = {
                str(row["state"]): int(row["count"])
                for row in self._connection.execute(
                    "SELECT state, COUNT(*) AS count FROM events GROUP BY state"
                ).fetchall()
            }
            dropped_row = self._connection.execute(
                "SELECT value FROM metadata WHERE key = 'dropped_events'"
            ).fetchone()
        return {
            "pending": counts.get("pending", 0),
            "dead": counts.get("dead", 0),
            "dropped": int(dropped_row["value"]) if dropped_row else 0,
        }

    def all_events(self) -> list[dict[str, Any]]:
        with self._lock:
            self._ensure_open()
            rows = self._connection.execute(
                "SELECT body FROM events ORDER BY created_at ASC"
            ).fetchall()
        return [json.loads(row["body"]) for row in rows]

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._connection.close()
            self._closed = True

    def _ensure_open(self) -> None:
        if self._closed:
            raise RuntimeError("event store is closed")
