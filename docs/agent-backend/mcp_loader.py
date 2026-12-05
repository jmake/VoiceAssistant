"""Async MCP server loader with per-server timeouts and fail-soft degradation."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import logging
from pathlib import Path
from typing import Any

from langchain_core.tools import BaseTool
from langchain_mcp_adapters.client import MultiServerMCPClient

logger = logging.getLogger(__name__)


@dataclass
class MCPBundle:
    """Loaded MCP client handle, tools, and any servers that failed startup."""

    client: MultiServerMCPClient | None = None
    tools: list[BaseTool] = field(default_factory=list)
    failed_servers: list[str] = field(default_factory=list)


def _normalize_connections(raw: dict[str, Any]) -> dict[str, dict[str, Any]]:
    servers = raw.get("mcpServers", raw) if isinstance(raw, dict) else {}
    if not isinstance(servers, dict):
        return {}
    normalized: dict[str, dict[str, Any]] = {}
    for name, cfg in servers.items():
        if not isinstance(cfg, dict):
            continue
        entry = dict(cfg)
        if "transport" not in entry:
            entry["transport"] = "stdio" if "command" in entry else "streamable_http"
        normalized[str(name)] = entry
    return normalized


async def load_mcp_tools(
    config_path: Path | None,
    server_timeout: float = 15.0,
    client_factory: Any = MultiServerMCPClient,
) -> MCPBundle:
    """Load tools from configured MCP servers without blocking startup on errors."""
    if config_path is None:
        return MCPBundle()
    if not config_path.is_file():
        logger.warning("MCP config file not found: %s", config_path)
        return MCPBundle()

    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("Failed to parse MCP config %s: %s", config_path, exc)
        return MCPBundle()

    connections = _normalize_connections(raw)
    if not connections:
        return MCPBundle()

    client = client_factory(connections)
    tools: list[BaseTool] = []
    failed: list[str] = []

    for server_name in connections:
        try:
            loaded = await asyncio.wait_for(
                client.get_tools(server_name=server_name),
                timeout=server_timeout,
            )
            tools.extend(loaded)
        except asyncio.TimeoutError:
            logger.warning(
                "MCP server '%s' timed out after %.1fs; skipping.",
                server_name,
                server_timeout,
            )
            failed.append(server_name)
        except Exception as exc:  # noqa: BLE001
            logger.warning("MCP server '%s' failed to load: %s", server_name, exc)
            failed.append(server_name)

    return MCPBundle(client=client, tools=tools, failed_servers=failed)
