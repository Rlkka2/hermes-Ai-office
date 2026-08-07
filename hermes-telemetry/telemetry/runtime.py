"""Hermes Hook event normalization and run lifecycle management."""

from __future__ import annotations

import threading
import time
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import Settings
from .redaction import sanitize, summarize_result, summarize_text
from .storage import SQLiteEventStore
from .transport import BatchSender
from .usage import HermesUsageReader, UsageSyncWorker


PLUGIN_VERSION = "0.2.0"


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass
class RunState:
    run_id: str
    session_id: str
    sequence_no: int
    started_monotonic: float
    model: str
    platform: str
    inferred: bool = False


class TelemetryRuntime:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        jsonl_path = settings.data_dir / "events.jsonl" if settings.write_jsonl else None
        self.store = SQLiteEventStore(
            settings.data_dir / "telemetry.db",
            max_queue_rows=settings.max_queue_rows,
            jsonl_path=jsonl_path,
            jsonl_max_bytes=settings.jsonl_max_bytes,
            jsonl_backup_count=settings.jsonl_backup_count,
        )
        generated_machine_id = f"hermes-{uuid.uuid4()}"
        self.machine_id = settings.machine_id or self.store.get_or_create_metadata(
            "machine_id", generated_machine_id
        )
        self.sender = BatchSender(settings, self.store, self.machine_id)
        self.usage_worker = UsageSyncWorker(
            HermesUsageReader(settings.state_db_path),
            self._record_usage_snapshot,
            delay_seconds=settings.usage_sync_delay_seconds,
        )
        self._lock = threading.RLock()
        self._runs: dict[str, RunState] = {}
        self._thread_sessions: dict[int, str] = {}
        self._session_sequences: dict[str, int] = {}
        self._closed = False

    def start(self) -> None:
        self.sender.start()
        if self.settings.usage_sync_enabled:
            self.usage_worker.start()
            pending_session_ids = {
                str(event.get("session_id"))
                for event in self.store.all_events()
                if event.get("session_id")
            }
            for session_id in pending_session_ids:
                self.usage_worker.schedule(session_id)

    def _record_usage_snapshot(
        self,
        session_id: str,
        snapshot: dict[str, Any],
        run_state: RunState | None,
    ) -> None:
        self._record(
            "usage.snapshot",
            session_id=session_id,
            run_state=run_state,
            payload=snapshot,
        )

    def _session_key(self, value: Any, kwargs: dict[str, Any] | None = None) -> str:
        if value:
            return str(value)
        context = kwargs or {}
        for name in ("session_id", "session_key", "task_id", "parent_session_id"):
            if context.get(name):
                return str(context[name])
        return "unknown-session"

    def _tool_session_key(
        self,
        tool_name: str,
        task_id: Any,
        kwargs: dict[str, Any] | None = None,
    ) -> str:
        context = kwargs or {}
        if str(tool_name).strip().lower() == "memory":
            for name in ("parent_session_id", "session_id", "session_key"):
                if context.get(name):
                    return str(context[name])
            # Official tool hooks guarantee task_id only. Memory can use an
            # internal task id, so prefer the active session for this thread.
            with self._lock:
                thread_session = self._thread_sessions.get(threading.get_ident())
                if thread_session and thread_session in self._runs:
                    return thread_session
                if self._runs:
                    return max(
                        self._runs.values(), key=lambda state: state.started_monotonic
                    ).session_id
        return self._session_key(task_id, context)

    def _next_session_sequence(self, session_id: str) -> int:
        with self._lock:
            next_value = self._session_sequences.get(session_id, 0) + 1
            self._session_sequences[session_id] = next_value
            return next_value

    def _next_run_sequence(self, state: RunState) -> int:
        with self._lock:
            state.sequence_no += 1
            return state.sequence_no

    def _record(
        self,
        event_type: str,
        *,
        session_id: str,
        payload: dict[str, Any],
        run_state: RunState | None = None,
    ) -> dict[str, Any]:
        sequence_no = (
            self._next_run_sequence(run_state)
            if run_state is not None
            else self._next_session_sequence(session_id)
        )
        event = {
            "schema_version": 1,
            "event_id": str(uuid.uuid4()),
            "event_type": event_type,
            "source": "hermes-agent",
            "plugin_version": PLUGIN_VERSION,
            "machine_id": self.machine_id,
            "session_id": session_id,
            "run_id": run_state.run_id if run_state else None,
            "sequence_no": sequence_no,
            "occurred_at": _utc_now(),
            "payload": sanitize(
                payload,
                capture_content=self.settings.capture_content,
                max_chars=self.settings.max_string_chars,
            ),
        }
        if self.store.enqueue(event):
            self.sender.notify()
        return event

    def _new_run(
        self,
        session_id: str,
        *,
        model: str = "",
        platform: str = "",
        inferred: bool = False,
    ) -> RunState:
        return RunState(
            run_id=str(uuid.uuid4()),
            session_id=session_id,
            sequence_no=0,
            started_monotonic=time.monotonic(),
            model=model,
            platform=platform,
            inferred=inferred,
        )

    def _ensure_run(self, session_id: str) -> RunState:
        with self._lock:
            state = self._runs.get(session_id)
            if state is None:
                state = self._new_run(session_id, inferred=True)
                self._runs[session_id] = state
                created = True
            else:
                created = False
        if created:
            self._record(
                "run.started",
                session_id=session_id,
                run_state=state,
                payload={"inferred": True, "reason": "first observed event was not pre_llm_call"},
            )
        return state

    def session_started(self, session_id: str, model: str, platform: str, **_: Any) -> None:
        key = self._session_key(session_id)
        self._record(
            "session.started",
            session_id=key,
            payload={"model": model, "platform": platform},
        )

    def run_started(
        self,
        session_id: str,
        user_message: Any,
        conversation_history: Any,
        is_first_turn: bool,
        model: str,
        platform: str,
        **_: Any,
    ) -> None:
        key = self._session_key(session_id)
        with self._lock:
            previous = self._runs.get(key)
        if previous is not None:
            self._record(
                "run.ended",
                session_id=key,
                run_state=previous,
                payload={"status": "superseded", "reason": "new run started before prior end"},
            )
        state = self._new_run(key, model=model, platform=platform)
        with self._lock:
            self._runs[key] = state
            self._thread_sessions[threading.get_ident()] = key
        history_count = len(conversation_history) if isinstance(conversation_history, list) else 0
        self._record(
            "run.started",
            session_id=key,
            run_state=state,
            payload={
                "model": model,
                "platform": platform,
                "is_first_turn": bool(is_first_turn),
                "conversation_message_count": history_count,
                "user_message": summarize_text(
                    user_message,
                    capture_content=self.settings.capture_content,
                    max_chars=self.settings.max_string_chars,
                ),
            },
        )

    def tool_started(
        self,
        tool_name: str,
        args: Any,
        task_id: str,
        **kwargs: Any,
    ) -> None:
        key = self._tool_session_key(tool_name, task_id, kwargs)
        state = self._ensure_run(key)
        self._record(
            "tool.started",
            session_id=key,
            run_state=state,
            payload={"tool_name": tool_name, "arguments": args or {}},
        )

    def tool_finished(
        self,
        tool_name: str,
        args: Any,
        result: Any,
        task_id: str,
        duration_ms: int,
        **kwargs: Any,
    ) -> None:
        key = self._tool_session_key(tool_name, task_id, kwargs)
        state = self._ensure_run(key)
        arguments = args if isinstance(args, Mapping) else {}
        is_background = bool(arguments.get("background"))
        self._record(
            "tool.finished",
            session_id=key,
            run_state=state,
            payload={
                "tool_name": tool_name,
                "arguments": args or {},
                "duration_ms": int(duration_ms or 0),
                "execution_mode": "background" if is_background else "foreground",
                "completion_scope": "dispatch" if is_background else "execution",
                "result": summarize_result(
                    result,
                    capture_content=self.settings.capture_content,
                    max_chars=self.settings.max_string_chars,
                    background=is_background,
                ),
            },
        )

    def run_output_created(
        self,
        session_id: str,
        assistant_response: Any,
        model: str,
        platform: str,
        **_: Any,
    ) -> None:
        key = self._session_key(session_id)
        state = self._ensure_run(key)
        self._record(
            "run.output_created",
            session_id=key,
            run_state=state,
            payload={
                "model": model,
                "platform": platform,
                "assistant_response": summarize_text(
                    assistant_response,
                    capture_content=self.settings.capture_content,
                    max_chars=self.settings.max_string_chars,
                ),
            },
        )

    def run_ended(
        self,
        session_id: str,
        completed: bool,
        interrupted: bool,
        model: str,
        platform: str,
        **_: Any,
    ) -> None:
        key = self._session_key(session_id)
        state = self._ensure_run(key)
        if interrupted:
            status = "interrupted"
        elif completed:
            status = "completed"
        else:
            status = "incomplete"
        self._record(
            "run.ended",
            session_id=key,
            run_state=state,
            payload={
                "status": status,
                "completed": bool(completed),
                "interrupted": bool(interrupted),
                "model": model or state.model,
                "platform": platform or state.platform,
                "duration_ms": int((time.monotonic() - state.started_monotonic) * 1000),
            },
        )
        if self.settings.usage_sync_enabled:
            self.usage_worker.schedule(key, state)
        with self._lock:
            if self._runs.get(key) is state:
                self._runs.pop(key, None)
            if self._thread_sessions.get(threading.get_ident()) == key:
                self._thread_sessions.pop(threading.get_ident(), None)

    def session_finalized(self, session_id: str | None, platform: str, **_: Any) -> None:
        key = self._session_key(session_id)
        with self._lock:
            active = self._runs.get(key)
        if active is not None:
            self._record(
                "run.ended",
                session_id=key,
                run_state=active,
                payload={"status": "finalized", "completed": False, "interrupted": True},
            )
            with self._lock:
                self._runs.pop(key, None)
                if self._thread_sessions.get(threading.get_ident()) == key:
                    self._thread_sessions.pop(threading.get_ident(), None)
        self._record(
            "session.finalized",
            session_id=key,
            payload={"platform": platform},
        )
        if self.settings.usage_sync_enabled:
            self.usage_worker.schedule(key)
        self.sender.notify()

    def session_reset(self, session_id: str, platform: str, **_: Any) -> None:
        key = self._session_key(session_id)
        self._record(
            "session.reset",
            session_id=key,
            payload={"platform": platform},
        )

    def subagent_finished(
        self,
        parent_session_id: str,
        child_role: str | None,
        child_summary: Any,
        child_status: str,
        duration_ms: int,
        **_: Any,
    ) -> None:
        key = self._session_key(parent_session_id)
        state = self._ensure_run(key)
        self._record(
            "subagent.finished",
            session_id=key,
            run_state=state,
            payload={
                "child_role": child_role,
                "child_status": child_status,
                "duration_ms": int(duration_ms or 0),
                "child_summary": summarize_text(
                    child_summary,
                    capture_content=self.settings.capture_content,
                    max_chars=self.settings.max_string_chars,
                ),
            },
        )

    def approval_requested(
        self,
        command: str,
        description: str,
        pattern_key: str,
        pattern_keys: list[str] | None,
        session_key: str,
        surface: str,
        **_: Any,
    ) -> None:
        key = self._session_key(session_key)
        state = self._ensure_run(key)
        self._record(
            "approval.requested",
            session_id=key,
            run_state=state,
            payload={
                "command": command,
                "description": description,
                "pattern_key": pattern_key,
                "pattern_keys": pattern_keys or [],
                "surface": surface,
            },
        )

    def approval_responded(
        self,
        command: str,
        description: str,
        pattern_key: str,
        pattern_keys: list[str] | None,
        session_key: str,
        surface: str,
        choice: str,
        **_: Any,
    ) -> None:
        key = self._session_key(session_key)
        state = self._ensure_run(key)
        self._record(
            "approval.responded",
            session_id=key,
            run_state=state,
            payload={
                "command": command,
                "description": description,
                "pattern_key": pattern_key,
                "pattern_keys": pattern_keys or [],
                "surface": surface,
                "choice": choice,
            },
        )

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
        self.usage_worker.stop()
        self.sender.stop()
        self.store.close()

    @property
    def database_path(self) -> Path:
        return self.store.database_path
