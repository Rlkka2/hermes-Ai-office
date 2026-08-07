from __future__ import annotations

import unittest

from telemetry.redaction import REDACTED, sanitize, summarize_result


class RedactionTests(unittest.TestCase):
    def test_redacts_sensitive_keys_recursively(self) -> None:
        value = {
            "headers": {"Authorization": "Bearer abcdefghijklmnop"},
            "password": "correct-horse-battery-staple",
            "nested": {"api_key": "sk-abcdefghijklmnopqrstuvwxyz"},
        }

        result = sanitize(value, capture_content=False, max_chars=1000)

        self.assertEqual(result["headers"]["Authorization"], REDACTED)
        self.assertEqual(result["password"], REDACTED)
        self.assertEqual(result["nested"]["api_key"], REDACTED)

    def test_replaces_inline_tokens_and_url_credentials(self) -> None:
        value = "Bearer abcdefghijklmnop sk-abcdefghijklmnopqrstuvwxyz https://user:pass@example.com/a"

        result = sanitize(value, capture_content=False, max_chars=1000)

        self.assertNotIn("abcdefghijklmnop", result)
        self.assertNotIn("user:pass", result)
        self.assertIn(REDACTED, result)

    def test_redacts_cli_flags_environment_assignments_and_hyphenated_keys(self) -> None:
        value = {
            "x-api-key": "plain-secret-value",
            "command": "deploy --password hunter2 API_TOKEN=abcdef123456",
        }

        result = sanitize(value, capture_content=False, max_chars=1000)

        self.assertEqual(result["x-api-key"], REDACTED)
        self.assertNotIn("hunter2", result["command"])
        self.assertNotIn("abcdef123456", result["command"])
        self.assertIn("--password [REDACTED]", result["command"])
        self.assertIn("API_TOKEN=[REDACTED]", result["command"])

    def test_content_is_summarized_by_default(self) -> None:
        result = sanitize(
            {"content": "private document"},
            capture_content=False,
            max_chars=1000,
        )

        self.assertEqual(result["content"]["char_count"], 16)
        self.assertNotIn("content", result["content"])
        self.assertEqual(len(result["content"]["sha256"]), 64)

    def test_result_extracts_error_without_full_body(self) -> None:
        result = summarize_result(
            '{"error":"Bearer abcdefghijklmnop failed"}',
            capture_content=False,
            max_chars=1000,
        )

        self.assertTrue(result["has_error"])
        self.assertEqual(result["outcome"], "error")
        self.assertNotIn("abcdefghijklmnop", result["error_summary"])
        self.assertNotIn("content", result)

    def test_result_infers_success_from_exit_code(self) -> None:
        result = summarize_result(
            '{"exit_code":0,"output":"done"}',
            capture_content=False,
            max_chars=1000,
        )

        self.assertEqual(result["outcome"], "success")
        self.assertEqual(result["exit_code"], 0)
        self.assertEqual(result["completion_scope"], "execution")

    def test_background_result_only_reports_dispatch_acceptance(self) -> None:
        result = summarize_result(
            '{"status":"success","job_id":"job-1"}',
            capture_content=False,
            max_chars=1000,
            background=True,
        )

        self.assertEqual(result["outcome"], "accepted")
        self.assertEqual(result["completion_scope"], "dispatch")


if __name__ == "__main__":
    unittest.main()
