from __future__ import annotations

import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

from telemetry.usage import HermesUsageReader, UsageSyncWorker


def create_state_database(path: Path) -> None:
    connection = sqlite3.connect(path)
    try:
        connection.executescript(
            """
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY, model TEXT, api_call_count INTEGER,
                input_tokens INTEGER, output_tokens INTEGER,
                cache_read_tokens INTEGER, cache_write_tokens INTEGER,
                reasoning_tokens INTEGER, estimated_cost_usd REAL,
                actual_cost_usd REAL, cost_status TEXT, cost_source TEXT,
                pricing_version TEXT
            );
            CREATE TABLE session_model_usage (
                session_id TEXT, model TEXT, billing_provider TEXT,
                billing_base_url TEXT, billing_mode TEXT, task TEXT,
                api_call_count INTEGER, input_tokens INTEGER,
                output_tokens INTEGER, cache_read_tokens INTEGER,
                cache_write_tokens INTEGER, reasoning_tokens INTEGER,
                estimated_cost_usd REAL, actual_cost_usd REAL,
                cost_status TEXT, cost_source TEXT,
                first_seen REAL, last_seen REAL
            );
            INSERT INTO sessions VALUES (
                'session-1', 'model-a', 2, 100, 20, 300, 4, 8,
                0.0125, NULL, 'estimated', 'pricing-docs', '2026-08'
            );
            INSERT INTO session_model_usage VALUES (
                'session-1', 'model-a', 'provider-a', 'https://example.invalid',
                'api', 'main', 2, 100, 20, 300, 4, 8,
                0.0125, NULL, 'estimated', 'pricing-docs', 1.0, 2.0
            );
            """
        )
        connection.commit()
    finally:
        connection.close()


class UsageReaderTests(unittest.TestCase):
    def test_reads_aggregate_and_model_breakdown(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "state.db"
            create_state_database(database)
            snapshot = HermesUsageReader(database).read("session-1")
            self.assertIsNotNone(snapshot)
            assert snapshot is not None
            self.assertEqual(snapshot["aggregate"]["input_tokens"], 100)
            self.assertEqual(snapshot["aggregate"]["reasoning_tokens"], 8)
            self.assertIsNone(snapshot["aggregate"]["actual_cost_usd"])
            self.assertEqual(snapshot["model_usage"][0]["billing_provider"], "provider-a")

    def test_missing_database_or_session_is_safe(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertIsNone(HermesUsageReader(root / "missing.db").read("session-1"))
            database = root / "state.db"
            create_state_database(database)
            self.assertIsNone(HermesUsageReader(database).read("unknown"))

    def test_background_worker_records_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "state.db"
            create_state_database(database)
            completed = threading.Event()
            captured: list[tuple[str, dict[str, object], object]] = []

            def callback(session_id: str, snapshot: dict[str, object], context: object) -> None:
                captured.append((session_id, snapshot, context))
                completed.set()

            worker = UsageSyncWorker(
                HermesUsageReader(database),
                callback,
                delay_seconds=0,
            )
            worker.start()
            try:
                worker.schedule("session-1", "run-context")
                self.assertTrue(completed.wait(1))
                self.assertEqual(captured[0][0], "session-1")
                self.assertEqual(captured[0][2], "run-context")
            finally:
                worker.stop()


if __name__ == "__main__":
    unittest.main()
