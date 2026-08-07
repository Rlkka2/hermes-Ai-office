from __future__ import annotations

import tempfile
import time
import unittest
from pathlib import Path

from telemetry.storage import SQLiteEventStore


def event(event_id: str) -> dict[str, object]:
    return {"event_id": event_id, "event_type": "test", "payload": {"value": event_id}}


class StorageTests(unittest.TestCase):
    def test_enqueue_is_idempotent_and_writes_jsonl(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = SQLiteEventStore(
                root / "telemetry.db",
                max_queue_rows=10,
                jsonl_path=root / "events.jsonl",
            )
            try:
                self.assertTrue(store.enqueue(event("evt-1")))
                self.assertFalse(store.enqueue(event("evt-1")))
                self.assertEqual(store.stats()["pending"], 1)
                self.assertEqual(len((root / "events.jsonl").read_text(encoding="utf-8").splitlines()), 1)
            finally:
                store.close()

    def test_failed_event_becomes_dead_letter(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = SQLiteEventStore(
                Path(directory) / "telemetry.db",
                max_queue_rows=10,
            )
            try:
                store.enqueue(event("evt-1"))
                store.mark_failed(
                    ["evt-1"],
                    error="network unavailable",
                    retry_at=time.time() - 1,
                    max_attempts=1,
                )
                self.assertEqual(store.stats(), {"pending": 0, "dead": 1, "dropped": 0})
            finally:
                store.close()

    def test_queue_limit_keeps_latest_events(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = SQLiteEventStore(
                Path(directory) / "telemetry.db",
                max_queue_rows=2,
            )
            try:
                store.enqueue(event("evt-1"))
                store.enqueue(event("evt-2"))
                store.enqueue(event("evt-3"))
                ids = [item["event_id"] for item in store.all_events()]
                self.assertEqual(ids, ["evt-2", "evt-3"])
                self.assertEqual(store.stats()["dropped"], 1)
            finally:
                store.close()

    def test_jsonl_rotates_at_configured_size(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            jsonl = root / "events.jsonl"
            store = SQLiteEventStore(
                root / "telemetry.db",
                max_queue_rows=10,
                jsonl_path=jsonl,
                jsonl_max_bytes=100,
                jsonl_backup_count=2,
            )
            try:
                store.enqueue(event("evt-1-with-a-long-identifier"))
                store.enqueue(event("evt-2-with-a-long-identifier"))
                self.assertTrue(jsonl.exists())
                self.assertTrue((root / "events.jsonl.1").exists())
            finally:
                store.close()


if __name__ == "__main__":
    unittest.main()
