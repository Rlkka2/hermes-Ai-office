from __future__ import annotations

import json
import tempfile
import threading
import unittest
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from telemetry.config import Settings
from telemetry.storage import SQLiteEventStore
from telemetry.transport import BatchSender


class CaptureHandler(BaseHTTPRequestHandler):
    requests: list[dict[str, object]] = []

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        self.__class__.requests.append(
            {"headers": dict(self.headers.items()), "json": json.loads(body)}
        )
        self.send_response(202)
        self.end_headers()
        self.wfile.write(b"accepted")

    def log_message(self, format: str, *args: object) -> None:
        del format, args


class TransportTests(unittest.TestCase):
    def test_batch_delivery_with_auth_and_signature(self) -> None:
        CaptureHandler.requests = []
        server = ThreadingHTTPServer(("127.0.0.1", 0), CaptureHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                endpoint = f"http://127.0.0.1:{server.server_port}/events"
                settings = replace(
                    Settings.from_env(root),
                    data_dir=root,
                    endpoint=endpoint,
                    api_key="machine-token",
                    signing_secret="signing-secret",
                    machine_id="test-machine",
                )
                store = SQLiteEventStore(root / "telemetry.db", max_queue_rows=10)
                try:
                    store.enqueue({"event_id": "evt-1", "event_type": "test"})
                    sender = BatchSender(settings, store, "test-machine")
                    self.assertEqual(sender.flush_once(), 1)
                    self.assertEqual(store.stats()["pending"], 0)
                    request = CaptureHandler.requests[0]
                    headers = request["headers"]
                    self.assertEqual(headers["Authorization"], "Bearer machine-token")
                    self.assertEqual(headers["X-Hermes-Machine-Id"], "test-machine")
                    self.assertTrue(headers["X-Telemetry-Signature"].startswith("sha256="))
                    self.assertEqual(request["json"]["events"][0]["event_id"], "evt-1")
                finally:
                    store.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
