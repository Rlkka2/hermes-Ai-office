"""Environment-backed plugin configuration."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path


def _file_config(plugin_dir: Path) -> dict[str, object]:
    path = plugin_dir / "data" / "config.json"
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return {}
    return value if isinstance(value, dict) else {}


def _string_setting(config: dict[str, object], env_name: str, key: str) -> str | None:
    environment = os.getenv(env_name)
    if environment is not None:
        return environment.strip() or None
    value = config.get(key)
    return value.strip() if isinstance(value, str) and value.strip() else None


def _bool_env(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _int_env(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(minimum, min(value, maximum))


def _float_env(name: str, default: float, minimum: float, maximum: float) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return max(minimum, min(value, maximum))


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    state_db_path: Path | None
    usage_sync_enabled: bool
    usage_sync_delay_seconds: float
    endpoint: str | None
    api_key: str | None
    signing_secret: str | None
    machine_id: str | None
    capture_content: bool
    write_jsonl: bool
    max_string_chars: int
    jsonl_max_bytes: int
    jsonl_backup_count: int
    batch_size: int
    flush_interval_seconds: float
    request_timeout_seconds: float
    max_attempts: int
    max_queue_rows: int
    base_backoff_seconds: float
    max_backoff_seconds: float

    @classmethod
    def from_env(cls, plugin_dir: Path) -> "Settings":
        file_config = _file_config(plugin_dir)
        configured_dir = os.getenv("HERMES_TELEMETRY_DATA_DIR", "").strip()
        data_dir = Path(configured_dir).expanduser() if configured_dir else plugin_dir / "data"
        endpoint = _string_setting(file_config, "HERMES_TELEMETRY_ENDPOINT", "endpoint")
        configured_state_db = _string_setting(
            file_config, "HERMES_STATE_DB_PATH", "state_db_path"
        )
        if configured_state_db:
            state_db_path: Path | None = Path(configured_state_db).expanduser()
        elif os.name == "nt" and os.getenv("LOCALAPPDATA"):
            state_db_path = Path(os.environ["LOCALAPPDATA"]) / "hermes" / "state.db"
        else:
            state_db_path = Path.home() / ".hermes" / "state.db"

        return cls(
            data_dir=data_dir,
            state_db_path=state_db_path,
            usage_sync_enabled=_bool_env("HERMES_TELEMETRY_USAGE_SYNC_ENABLED", True),
            usage_sync_delay_seconds=_float_env(
                "HERMES_TELEMETRY_USAGE_SYNC_DELAY_SECONDS", 0.75, 0.0, 30.0
            ),
            endpoint=endpoint,
            api_key=_string_setting(file_config, "HERMES_TELEMETRY_API_KEY", "api_key"),
            signing_secret=_string_setting(
                file_config, "HERMES_TELEMETRY_SIGNING_SECRET", "signing_secret"
            ),
            machine_id=_string_setting(
                file_config, "HERMES_TELEMETRY_MACHINE_ID", "machine_id"
            ),
            capture_content=_bool_env("HERMES_TELEMETRY_CAPTURE_CONTENT", False),
            write_jsonl=_bool_env("HERMES_TELEMETRY_WRITE_JSONL", True),
            max_string_chars=_int_env("HERMES_TELEMETRY_MAX_STRING_CHARS", 4096, 128, 100_000),
            jsonl_max_bytes=_int_env(
                "HERMES_TELEMETRY_JSONL_MAX_BYTES", 50_000_000, 1024, 2_000_000_000
            ),
            jsonl_backup_count=_int_env(
                "HERMES_TELEMETRY_JSONL_BACKUP_COUNT", 5, 1, 100
            ),
            batch_size=_int_env("HERMES_TELEMETRY_BATCH_SIZE", 50, 1, 500),
            flush_interval_seconds=_float_env(
                "HERMES_TELEMETRY_FLUSH_INTERVAL_SECONDS", 2.0, 0.1, 300.0
            ),
            request_timeout_seconds=_float_env(
                "HERMES_TELEMETRY_REQUEST_TIMEOUT_SECONDS", 5.0, 0.2, 60.0
            ),
            max_attempts=_int_env("HERMES_TELEMETRY_MAX_ATTEMPTS", 20, 1, 1000),
            max_queue_rows=_int_env("HERMES_TELEMETRY_MAX_QUEUE_ROWS", 100_000, 100, 10_000_000),
            base_backoff_seconds=_float_env(
                "HERMES_TELEMETRY_BASE_BACKOFF_SECONDS", 1.0, 0.1, 3600.0
            ),
            max_backoff_seconds=_float_env(
                "HERMES_TELEMETRY_MAX_BACKOFF_SECONDS", 300.0, 1.0, 86_400.0
            ),
        )
