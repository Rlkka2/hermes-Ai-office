from __future__ import annotations

import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from telemetry.config import Settings
from telemetry.runtime import TelemetryRuntime


class RuntimeTests(unittest.TestCase):
    def test_full_run_lifecycle_is_ordered_and_private(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            settings = replace(
                Settings.from_env(root),
                data_dir=root,
                endpoint=None,
                api_key=None,
                signing_secret=None,
                machine_id="test-machine",
                capture_content=False,
            )
            runtime = TelemetryRuntime(settings)
            try:
                runtime.session_started("session-1", "test-model", "cli")
                runtime.run_started(
                    "session-1",
                    "read my secret file",
                    [],
                    True,
                    "test-model",
                    "cli",
                )
                runtime.tool_started(
                    "read_file",
                    {"path": "config.json", "api_key": "sk-abcdefghijklmnopqrstuvwxyz"},
                    "session-1",
                )
                runtime.tool_finished(
                    "read_file",
                    {"path": "config.json"},
                    '{"success":true,"content":"private"}',
                    "session-1",
                    25,
                )
                runtime.run_output_created(
                    "session-1", "done with private data", "test-model", "cli"
                )
                runtime.run_ended("session-1", True, False, "test-model", "cli")

                events = runtime.store.all_events()
                event_types = [item["event_type"] for item in events]
                self.assertEqual(
                    event_types,
                    [
                        "session.started",
                        "run.started",
                        "tool.started",
                        "tool.finished",
                        "run.output_created",
                        "run.ended",
                    ],
                )
                run_events = [item for item in events if item["run_id"]]
                self.assertEqual(len({item["run_id"] for item in run_events}), 1)
                self.assertEqual(
                    [item["sequence_no"] for item in run_events], [1, 2, 3, 4, 5]
                )
                self.assertEqual(
                    events[2]["payload"]["arguments"]["api_key"], "[REDACTED]"
                )
                self.assertNotIn(
                    "content", events[1]["payload"]["user_message"]
                )
                self.assertNotIn(
                    "content", events[4]["payload"]["assistant_response"]
                )
            finally:
                runtime.close()

    def test_tool_without_run_creates_inferred_run(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            settings = replace(Settings.from_env(root), data_dir=root, endpoint=None)
            runtime = TelemetryRuntime(settings)
            try:
                runtime.tool_started("terminal", {"command": "pwd"}, "orphan-session")
                events = runtime.store.all_events()
                self.assertEqual([item["event_type"] for item in events], ["run.started", "tool.started"])
                self.assertTrue(events[0]["payload"]["inferred"])
            finally:
                runtime.close()

    def test_memory_tool_uses_parent_session_instead_of_internal_task(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            settings = replace(Settings.from_env(root), data_dir=root, endpoint=None)
            runtime = TelemetryRuntime(settings)
            try:
                runtime.run_started(
                    "parent-session", "remember this", [], False, "model", "desktop"
                )
                runtime.tool_started(
                    "memory",
                    {"action": "add", "target": "memory"},
                    "memory-internal-task",
                    session_id="parent-session",
                )
                runtime.tool_finished(
                    "memory",
                    {"action": "add", "target": "memory"},
                    {"status": "ok"},
                    "memory-internal-task",
                    12,
                    session_id="parent-session",
                )

                events = runtime.store.all_events()
                self.assertEqual(
                    [event["session_id"] for event in events],
                    ["parent-session", "parent-session", "parent-session"],
                )
                self.assertEqual(len({event["run_id"] for event in events}), 1)
                self.assertNotIn(
                    "memory-internal-task",
                    {event["session_id"] for event in events},
                )
            finally:
                runtime.close()

    def test_memory_tool_falls_back_to_task_id_without_parent_context(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            settings = replace(Settings.from_env(root), data_dir=root, endpoint=None)
            runtime = TelemetryRuntime(settings)
            try:
                runtime.tool_started(
                    "memory",
                    {"action": "search", "target": "memory"},
                    "memory-task-only",
                )
                runtime.tool_finished(
                    "memory",
                    {"action": "search", "target": "memory"},
                    {"status": "ok"},
                    "memory-task-only",
                    8,
                )

                events = runtime.store.all_events()
                self.assertEqual(
                    [event["session_id"] for event in events],
                    ["memory-task-only", "memory-task-only", "memory-task-only"],
                )
                self.assertEqual(
                    [event["event_type"] for event in events],
                    ["run.started", "tool.started", "tool.finished"],
                )
            finally:
                runtime.close()

    def test_memory_tool_uses_active_run_when_hook_only_provides_task_id(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            settings = replace(Settings.from_env(root), data_dir=root, endpoint=None)
            runtime = TelemetryRuntime(settings)
            try:
                runtime.run_started(
                    "parent-session", "remember this", [], False, "model", "desktop"
                )
                runtime.tool_started(
                    "memory",
                    {"action": "add", "target": "memory"},
                    "memory-internal-task",
                )
                runtime.tool_finished(
                    "memory",
                    {"action": "add", "target": "memory"},
                    {"status": "ok"},
                    "memory-internal-task",
                    12,
                )

                events = runtime.store.all_events()
                self.assertEqual(
                    [event["session_id"] for event in events],
                    ["parent-session", "parent-session", "parent-session"],
                )
                self.assertEqual(len({event["run_id"] for event in events}), 1)
            finally:
                runtime.close()

    def test_interruption_takes_priority_over_completed_flag(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            settings = replace(Settings.from_env(root), data_dir=root, endpoint=None)
            runtime = TelemetryRuntime(settings)
            try:
                runtime.run_started("session-1", "wait", [], False, "model", "desktop")
                runtime.run_ended("session-1", True, True, "model", "desktop")
                ended = runtime.store.all_events()[-1]
                self.assertEqual(ended["event_type"], "run.ended")
                self.assertEqual(ended["payload"]["status"], "interrupted")
                self.assertTrue(ended["payload"]["completed"])
                self.assertTrue(ended["payload"]["interrupted"])
            finally:
                runtime.close()

    def test_background_tool_is_marked_as_dispatch_only(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            settings = replace(Settings.from_env(root), data_dir=root, endpoint=None)
            runtime = TelemetryRuntime(settings)
            try:
                runtime.run_started("session-1", "wait", [], False, "model", "desktop")
                runtime.tool_finished(
                    "terminal",
                    {"command": "sleep 120", "background": True},
                    '{"status":"success","job_id":"job-1"}',
                    "session-1",
                    25,
                )
                event = runtime.store.all_events()[-1]
                self.assertEqual(event["payload"]["execution_mode"], "background")
                self.assertEqual(event["payload"]["completion_scope"], "dispatch")
                self.assertEqual(event["payload"]["result"]["outcome"], "accepted")
            finally:
                runtime.close()


if __name__ == "__main__":
    unittest.main()
