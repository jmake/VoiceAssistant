"""Factory for building the LangChain Deep Agent with tools, subagents, and memory."""
from __future__ import annotations

from datetime import datetime, timezone
import logging
from pathlib import Path
from typing import Any, Sequence

from deepagents import create_deep_agent
from deepagents.backends import FilesystemBackend
from langchain_core.language_models import BaseChatModel
from langchain_core.tools import BaseTool, tool
from langchain_ollama import ChatOllama
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import MemorySaver

from config import Settings

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = (
    "You are a concise, capable voice-first AI assistant. "
    "Respond in plain, clear spoken sentences unless the user explicitly asks for code. "
    "Use available tools and delegate specialized tasks to subagents when helpful."
)


def make_builtin_tools(workspace_dir: Path) -> list[BaseTool]:
    """Create custom Python tools scoped to the configured workspace."""
    root = workspace_dir.resolve()

    @tool
    def get_current_time() -> str:
        """Return the current UTC timestamp in ISO-8601 format."""
        return datetime.now(timezone.utc).isoformat()

    @tool
    def list_workspace_files(subdir: str = ".") -> str:
        """List non-hidden files and directories inside the agent workspace."""
        target = (root / subdir).resolve()
        if not target.is_relative_to(root):
            return "Access denied: path escapes workspace."
        if not target.exists() or not target.is_dir():
            return f"Directory not found: {subdir}"
        entries = sorted(
            p.name + ("/" if p.is_dir() else "")
            for p in target.iterdir()
            if not p.name.startswith(".")
        )
        return "\n".join(entries[:100]) if entries else "(empty directory)"

    return [get_current_time, list_workspace_files]


def resolve_model(
    model: str | BaseChatModel,
    ollama_base_url: str | None = None,
) -> str | BaseChatModel:
    """Resolve model spec, constructing ChatOllama for 'ollama:<name>' strings."""
    if not isinstance(model, str):
        return model
    if model.startswith("ollama:"):
        ollama_name = model.removeprefix("ollama:")
        kwargs: dict[str, Any] = {"model": ollama_name}
        if ollama_base_url:
            kwargs["base_url"] = ollama_base_url
        return ChatOllama(**kwargs)
    return model


def build_checkpointer(sqlite_path: Path | None = None) -> BaseCheckpointSaver:
    """Build a LangGraph checkpointer (SqliteSaver if configured & installed, else MemorySaver)."""
    if sqlite_path is not None:
        try:
            import sqlite3
            from langgraph.checkpoint.sqlite import SqliteSaver  # type: ignore[import-not-found]

            sqlite_path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(sqlite_path), check_same_thread=False)
            return SqliteSaver(conn)
        except Exception as exc:  # noqa: BLE001
            logger.warning("SqliteSaver unavailable (%s); falling back to MemorySaver.", exc)
    return MemorySaver()


def build_subagents(resolved_model: str | BaseChatModel) -> list[dict[str, Any]]:
    """Define specialized Deep Agent subagents."""
    return [
        {
            "name": "research",
            "description": "Investigate files, documentation, and synthesize concise factual findings.",
            "system_prompt": "You are a focused research specialist. Return concise, verified facts.",
            "model": resolved_model,
        },
        {
            "name": "coder",
            "description": "Inspect, design, and draft focused code changes or technical diagnostics.",
            "system_prompt": "You are a concise software engineering specialist. Be accurate and concrete.",
            "model": resolved_model,
        },
    ]


def build_deep_agent(
    settings: Settings,
    mcp_tools: Sequence[BaseTool] = (),
    *,
    model_override: str | BaseChatModel | None = None,
    extra_tools: Sequence[BaseTool] = (),
    checkpointer: BaseCheckpointSaver | None = None,
) -> Any:
    """Assemble the Deep Agent with builtin tools, MCP tools, subagents, and checkpointing."""
    resolved_model = resolve_model(
        model_override if model_override is not None else settings.model,
        ollama_base_url=settings.ollama_base_url,
    )
    tools: list[BaseTool] = [
        *make_builtin_tools(settings.workspace_dir),
        *extra_tools,
        *mcp_tools,
    ]
    backend = FilesystemBackend(root_dir=settings.workspace_dir, virtual_mode=True)
    saver = checkpointer if checkpointer is not None else build_checkpointer(settings.checkpointer_sqlite_path)
    return create_deep_agent(
        model=resolved_model,
        tools=tools,
        system_prompt=SYSTEM_PROMPT,
        subagents=build_subagents(resolved_model),
        backend=backend,
        checkpointer=saver,
    )
