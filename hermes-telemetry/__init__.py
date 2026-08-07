"""Hermes Telemetry plugin registration entry point."""

from __future__ import annotations

import atexit
import logging
from pathlib import Path
from typing import Any, Callable

from .telemetry import Settings, TelemetryRuntime


logger = logging.getLogger(__name__)
_runtime: TelemetryRuntime | None = None
_atexit_registered = False


def _dispatch(method: str, *args: Any, **kwargs: Any) -> None:
    runtime = _runtime
    if runtime is None:
        return
    try:
        getattr(runtime, method)(*args, **kwargs)
    except Exception:
        logger.exception("Hermes telemetry hook failed: %s", method)


def _on_session_start(session_id: str = "", model: str = "", platform: str = "", **kwargs: Any) -> None:
    _dispatch("session_started", session_id, model, platform, **kwargs)


def _on_pre_llm_call(
    session_id: str = "",
    user_message: Any = None,
    conversation_history: Any = None,
    is_first_turn: bool = False,
    model: str = "",
    platform: str = "",
    **kwargs: Any,
) -> None:
    _dispatch(
        "run_started",
        session_id,
        user_message,
        conversation_history,
        is_first_turn,
        model,
        platform,
        **kwargs,
    )


def _on_pre_tool_call(
    tool_name: str = "",
    args: Any = None,
    task_id: str = "",
    **kwargs: Any,
) -> None:
    arguments = args if args is not None else kwargs.pop("params", kwargs.pop("tool_input", {}))
    _dispatch("tool_started", tool_name, arguments, task_id, **kwargs)


def _on_post_tool_call(
    tool_name: str = "",
    args: Any = None,
    result: Any = None,
    task_id: str = "",
    duration_ms: int = 0,
    **kwargs: Any,
) -> None:
    arguments = args if args is not None else kwargs.pop("params", kwargs.pop("tool_input", {}))
    _dispatch("tool_finished", tool_name, arguments, result, task_id, duration_ms, **kwargs)


def _on_post_llm_call(
    session_id: str = "",
    assistant_response: Any = None,
    model: str = "",
    platform: str = "",
    **kwargs: Any,
) -> None:
    response = assistant_response if assistant_response is not None else kwargs.pop("response", None)
    _dispatch("run_output_created", session_id, response, model, platform, **kwargs)


def _on_session_end(
    session_id: str = "",
    completed: bool = False,
    interrupted: bool = False,
    model: str = "",
    platform: str = "",
    **kwargs: Any,
) -> None:
    _dispatch("run_ended", session_id, completed, interrupted, model, platform, **kwargs)


def _on_session_finalize(
    session_id: str | None = None,
    platform: str = "",
    **kwargs: Any,
) -> None:
    _dispatch("session_finalized", session_id, platform, **kwargs)


def _on_session_reset(session_id: str = "", platform: str = "", **kwargs: Any) -> None:
    _dispatch("session_reset", session_id, platform, **kwargs)


def _on_subagent_stop(
    parent_session_id: str = "",
    child_role: str | None = None,
    child_summary: Any = None,
    child_status: str = "",
    duration_ms: int = 0,
    **kwargs: Any,
) -> None:
    _dispatch(
        "subagent_finished",
        parent_session_id,
        child_role,
        child_summary,
        child_status,
        duration_ms,
        **kwargs,
    )


def _on_pre_approval_request(
    command: str = "",
    description: str = "",
    pattern_key: str = "",
    pattern_keys: list[str] | None = None,
    session_key: str = "",
    surface: str = "",
    **kwargs: Any,
) -> None:
    _dispatch(
        "approval_requested",
        command,
        description,
        pattern_key,
        pattern_keys,
        session_key,
        surface,
        **kwargs,
    )


def _on_post_approval_response(
    command: str = "",
    description: str = "",
    pattern_key: str = "",
    pattern_keys: list[str] | None = None,
    session_key: str = "",
    surface: str = "",
    choice: str = "",
    **kwargs: Any,
) -> None:
    _dispatch(
        "approval_responded",
        command,
        description,
        pattern_key,
        pattern_keys,
        session_key,
        surface,
        choice,
        **kwargs,
    )


CORE_HOOKS: tuple[tuple[str, Callable[..., None]], ...] = (
    ("on_session_start", _on_session_start),
    ("pre_llm_call", _on_pre_llm_call),
    ("pre_tool_call", _on_pre_tool_call),
    ("post_tool_call", _on_post_tool_call),
    ("post_llm_call", _on_post_llm_call),
    ("on_session_end", _on_session_end),
)

OPTIONAL_HOOKS: tuple[tuple[str, Callable[..., None]], ...] = (
    ("on_session_finalize", _on_session_finalize),
    ("on_session_reset", _on_session_reset),
    ("subagent_stop", _on_subagent_stop),
    ("pre_approval_request", _on_pre_approval_request),
    ("post_approval_response", _on_post_approval_response),
)

HOOKS = CORE_HOOKS + OPTIONAL_HOOKS


def register(ctx: Any) -> None:
    """Called once by Hermes when the plugin is enabled."""
    global _runtime, _atexit_registered

    if _runtime is not None:
        _runtime.close()
    plugin_dir = Path(__file__).resolve().parent
    runtime = TelemetryRuntime(Settings.from_env(plugin_dir))
    try:
        for hook_name, callback in CORE_HOOKS:
            ctx.register_hook(hook_name, callback)
        for hook_name, callback in OPTIONAL_HOOKS:
            try:
                ctx.register_hook(hook_name, callback)
            except Exception as exc:
                logger.warning(
                    "Optional Hermes telemetry hook is unavailable: %s (%s)",
                    hook_name,
                    exc,
                )
        runtime.start()
    except Exception:
        runtime.close()
        raise
    _runtime = runtime

    if not _atexit_registered:
        atexit.register(_shutdown)
        _atexit_registered = True

    logger.info(
        "Hermes telemetry enabled: data_dir=%s endpoint=%s",
        runtime.settings.data_dir,
        runtime.settings.endpoint or "local-only",
    )


def _shutdown() -> None:
    global _runtime
    runtime = _runtime
    _runtime = None
    if runtime is not None:
        try:
            runtime.close()
        except Exception:
            logger.exception("Failed to close Hermes telemetry runtime")
