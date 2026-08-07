from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path


PLUGIN_ROOT = Path(__file__).resolve().parents[1]


class FakeContext:
    def __init__(self, rejected: set[str] | None = None) -> None:
        self.hooks: dict[str, object] = {}
        self.rejected = rejected or set()

    def register_hook(self, name: str, callback: object) -> None:
        if name in self.rejected:
            raise ValueError(f"unsupported hook: {name}")
        self.hooks[name] = callback


class PluginRegistrationTests(unittest.TestCase):
    def test_registers_all_manifest_hooks(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            old_data_dir = os.environ.get("HERMES_TELEMETRY_DATA_DIR")
            old_endpoint = os.environ.get("HERMES_TELEMETRY_ENDPOINT")
            os.environ["HERMES_TELEMETRY_DATA_DIR"] = directory
            os.environ.pop("HERMES_TELEMETRY_ENDPOINT", None)
            module_name = "hermes_telemetry_plugin_test"
            spec = importlib.util.spec_from_file_location(
                module_name,
                PLUGIN_ROOT / "__init__.py",
                submodule_search_locations=[str(PLUGIN_ROOT)],
            )
            self.assertIsNotNone(spec)
            self.assertIsNotNone(spec.loader)
            module = importlib.util.module_from_spec(spec)
            sys.modules[module_name] = module
            try:
                spec.loader.exec_module(module)
                context = FakeContext()
                module.register(context)
                expected = {name for name, _ in module.HOOKS}
                self.assertEqual(set(context.hooks), expected)
                self.assertTrue((Path(directory) / "telemetry.db").exists())
            finally:
                if "module" in locals() and hasattr(module, "_shutdown"):
                    module._shutdown()
                sys.modules.pop(module_name, None)
                if old_data_dir is None:
                    os.environ.pop("HERMES_TELEMETRY_DATA_DIR", None)
                else:
                    os.environ["HERMES_TELEMETRY_DATA_DIR"] = old_data_dir
                if old_endpoint is None:
                    os.environ.pop("HERMES_TELEMETRY_ENDPOINT", None)
                else:
                    os.environ["HERMES_TELEMETRY_ENDPOINT"] = old_endpoint

    def test_optional_hook_can_be_missing(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            old_data_dir = os.environ.get("HERMES_TELEMETRY_DATA_DIR")
            os.environ["HERMES_TELEMETRY_DATA_DIR"] = directory
            module_name = "hermes_telemetry_plugin_optional_test"
            spec = importlib.util.spec_from_file_location(
                module_name,
                PLUGIN_ROOT / "__init__.py",
                submodule_search_locations=[str(PLUGIN_ROOT)],
            )
            self.assertIsNotNone(spec)
            self.assertIsNotNone(spec.loader)
            module = importlib.util.module_from_spec(spec)
            sys.modules[module_name] = module
            try:
                spec.loader.exec_module(module)
                context = FakeContext({"subagent_stop", "pre_approval_request"})
                module.register(context)
                core_names = {name for name, _ in module.CORE_HOOKS}
                self.assertTrue(core_names.issubset(context.hooks))
                self.assertNotIn("subagent_stop", context.hooks)
                self.assertNotIn("pre_approval_request", context.hooks)
            finally:
                if "module" in locals() and hasattr(module, "_shutdown"):
                    module._shutdown()
                sys.modules.pop(module_name, None)
                if old_data_dir is None:
                    os.environ.pop("HERMES_TELEMETRY_DATA_DIR", None)
                else:
                    os.environ["HERMES_TELEMETRY_DATA_DIR"] = old_data_dir


if __name__ == "__main__":
    unittest.main()
