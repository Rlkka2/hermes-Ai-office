"""Recursive secret redaction and privacy-aware payload summarization."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from typing import Any


REDACTED = "[REDACTED]"
MAX_DEPTH = 8
MAX_ITEMS = 100

_SENSITIVE_KEY = re.compile(
    r"(^|_)(api_?key|access_?token|refresh_?token|auth(orization)?|bearer|cookie|"
    r"password|passwd|secret|private_?key|client_?secret|credential(s)?)(_|$)",
    re.IGNORECASE,
)
_CONTENT_KEY = re.compile(
    r"^(content|body|text|prompt|message|messages|conversation_history|file_content|data)$",
    re.IGNORECASE,
)
_SECRET_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{8,}"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{16,}"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"),
    re.compile(
        r"(?i)(--?(?:password|passwd|token|api[-_]?key|secret)(?:=|\s+))([^\s]+)"
    ),
    re.compile(
        r"(?i)(\b[A-Z0-9_]*(?:PASSWORD|PASSWD|TOKEN|API_KEY|SECRET)[A-Z0-9_]*=)([^\s]+)"
    ),
    re.compile(r"(?i)(https?://)([^/@\s:]+):([^/@\s]+)@"),
)


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()


def _redact_string(value: str, max_chars: int) -> str:
    result = value
    for pattern in _SECRET_PATTERNS:
        if pattern.pattern.startswith("(?i)(https?"):
            result = pattern.sub(r"\1[REDACTED]@", result)
        elif "(?:password|passwd|token" in pattern.pattern or "PASSWORD|PASSWD|TOKEN" in pattern.pattern:
            result = pattern.sub(r"\1[REDACTED]", result)
        else:
            result = pattern.sub(REDACTED, result)
    if len(result) > max_chars:
        omitted = len(result) - max_chars
        return f"{result[:max_chars]}...[TRUNCATED {omitted} chars]"
    return result


def summarize_text(value: Any, *, capture_content: bool, max_chars: int) -> dict[str, Any]:
    text = "" if value is None else str(value)
    summary: dict[str, Any] = {
        "char_count": len(text),
        "sha256": _digest(text),
    }
    if capture_content:
        summary["content"] = _redact_string(text, max_chars)
    return summary


def sanitize(
    value: Any,
    *,
    capture_content: bool,
    max_chars: int,
    key: str | None = None,
    depth: int = 0,
) -> Any:
    if key and _SENSITIVE_KEY.search(key.replace("-", "_")):
        return REDACTED
    if depth > MAX_DEPTH:
        return "[MAX_DEPTH]"
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, bytes):
        return {"byte_count": len(value), "sha256": hashlib.sha256(value).hexdigest()}
    if isinstance(value, str):
        if key and _CONTENT_KEY.match(key) and not capture_content:
            return summarize_text(value, capture_content=False, max_chars=max_chars)
        return _redact_string(value, max_chars)
    if isinstance(value, Mapping):
        result: dict[str, Any] = {}
        for index, (item_key, item_value) in enumerate(value.items()):
            if index >= MAX_ITEMS:
                result["__truncated_items__"] = len(value) - MAX_ITEMS
                break
            string_key = str(item_key)
            result[string_key] = sanitize(
                item_value,
                capture_content=capture_content,
                max_chars=max_chars,
                key=string_key,
                depth=depth + 1,
            )
        return result
    if isinstance(value, Sequence):
        items = list(value[:MAX_ITEMS]) if hasattr(value, "__getitem__") else list(value)[:MAX_ITEMS]
        result = [
            sanitize(
                item,
                capture_content=capture_content,
                max_chars=max_chars,
                depth=depth + 1,
            )
            for item in items
        ]
        if len(value) > MAX_ITEMS:
            result.append({"__truncated_items__": len(value) - MAX_ITEMS})
        return result
    return _redact_string(str(value), max_chars)


def summarize_result(
    value: Any,
    *,
    capture_content: bool,
    max_chars: int,
    background: bool = False,
) -> dict[str, Any]:
    text = "" if value is None else str(value)
    summary = summarize_text(text, capture_content=capture_content, max_chars=max_chars)
    parsed: Any = None
    try:
        parsed = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        pass

    if isinstance(parsed, Mapping):
        explicit_success = parsed.get("success")
        status_value = str(parsed.get("status", "")).strip().lower()
        exit_code = None
        for field in ("exit_code", "return_code", "returncode"):
            candidate = parsed.get(field)
            if isinstance(candidate, int) and not isinstance(candidate, bool):
                exit_code = candidate
                break
        error = parsed.get("error")
        if not error and explicit_success is False:
            error = parsed.get("message") or "tool reported success=false"

        status_is_error = status_value in {"error", "failed", "failure", "cancelled"}
        status_is_success = status_value in {"ok", "success", "succeeded", "completed"}
        has_error = bool(
            error
            or explicit_success is False
            or (exit_code is not None and exit_code != 0)
            or status_is_error
        )

        if has_error:
            outcome = "error"
        elif background:
            outcome = "accepted"
        elif explicit_success is True or exit_code == 0 or status_is_success:
            outcome = "success"
        else:
            outcome = "unknown"

        summary["success"] = explicit_success
        summary["has_error"] = has_error
        summary["outcome"] = outcome
        summary["completion_scope"] = "dispatch" if background else "execution"
        if exit_code is not None:
            summary["exit_code"] = exit_code
        if error:
            summary["error_summary"] = _redact_string(str(error), min(max_chars, 1000))
    else:
        has_error = bool(re.search(r"(?i)\b(error|exception|failed)\b", text[:2000]))
        summary["has_error"] = has_error
        summary["outcome"] = "error" if has_error else ("accepted" if background else "unknown")
        summary["completion_scope"] = "dispatch" if background else "execution"
    return summary
