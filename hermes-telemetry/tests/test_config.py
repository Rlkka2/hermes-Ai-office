from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from telemetry.config import Settings


class ConfigTests(unittest.TestCase):
    def test_local_config_and_environment_precedence(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "data").mkdir()
            (root / "data" / "config.json").write_text(
                json.dumps({
                    "endpoint": "http://file.example/events",
                    "api_key": "file-token",
                    "state_db_path": str(root / "state.db"),
                }),
                encoding="utf-8",
            )
            with patch.dict(
                os.environ,
                {
                    "HERMES_TELEMETRY_ENDPOINT": "http://env.example/events",
                    "HERMES_TELEMETRY_API_KEY": "env-token",
                },
                clear=False,
            ):
                settings = Settings.from_env(root)
            self.assertEqual(settings.endpoint, "http://env.example/events")
            self.assertEqual(settings.api_key, "env-token")
            self.assertEqual(settings.state_db_path, root / "state.db")


if __name__ == "__main__":
    unittest.main()
