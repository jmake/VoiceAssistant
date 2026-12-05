"""Configuration loader for the Voice + Deep Agent FastAPI backend."""
from __future__ import annotations

from dataclasses import dataclass, field
import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
DEFAULT_WORKSPACE = BACKEND_DIR.parent

DEFAULT_ORIGINS = (
    "http://127.0.0.1:3000",
    "http://localhost:3000",
    "http://127.0.0.1:4173",
    "http://localhost:4173",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
    "http://127.0.0.1:8080",
    "http://localhost:8080",
)


def _parse_origins(raw: str | None) -> list[str]:
    if not raw or not raw.strip():
        return list(DEFAULT_ORIGINS)
    return [item.strip() for item in raw.split(",") if item.strip()]


def _parse_float(raw: str | None, default: float) -> float:
    if not raw:
        return default
    try:
        value = float(raw)
        return value if value > 0 else default
    except ValueError:
        return default


def _parse_int(raw: str | None, default: int) -> int:
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    """Runtime settings loaded from environment variables."""

    model: str = "ollama:glm-4.7-flash:latest"
    ollama_base_url: str | None = None
    workspace_dir: Path = DEFAULT_WORKSPACE
    mcp_config_path: Path | None = None
    mcp_server_timeout: float = 15.0
    allowed_origins: list[str] = field(default_factory=lambda: list(DEFAULT_ORIGINS))
    api_token: str = ""
    checkpointer_sqlite_path: Path | None = None
    host: str = "127.0.0.1"
    port: int = 8000


def load_settings() -> Settings:
    """Read backend settings from the current process environment."""
    workspace_raw = os.environ.get("AGENT_WORKSPACE_DIR", "").strip()
    workspace_dir = (
        Path(workspace_raw).expanduser().resolve()
        if workspace_raw
        else DEFAULT_WORKSPACE
    )

    mcp_raw = os.environ.get("MCP_CONFIG_PATH", "").strip()
    mcp_config_path = Path(mcp_raw).expanduser().resolve() if mcp_raw else None

    sqlite_raw = os.environ.get("CHECKPOINTER_SQLITE_PATH", "").strip()
    sqlite_path = Path(sqlite_raw).expanduser().resolve() if sqlite_raw else None

    ollama_url = os.environ.get("OLLAMA_BASE_URL", "").strip() or None

    return Settings(
        model=os.environ.get("DEEPAGENT_MODEL", "ollama:glm-4.7-flash:latest").strip()
        or "ollama:glm-4.7-flash:latest",
        ollama_base_url=ollama_url,
        workspace_dir=workspace_dir,
        mcp_config_path=mcp_config_path,
        mcp_server_timeout=_parse_float(os.environ.get("MCP_SERVER_TIMEOUT"), 15.0),
        allowed_origins=_parse_origins(os.environ.get("ALLOWED_ORIGINS")),
        api_token=os.environ.get("AGENT_API_TOKEN", "").strip(),
        checkpointer_sqlite_path=sqlite_path,
        host="127.0.0.1",
        port=_parse_int(os.environ.get("AGENT_PORT"), 8000),
    )
