"""Live Ollama integration test for POST /api/chat/stream (skips if Ollama is offline)."""
from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient
import httpx
import pytest

from config import load_settings
from mcp_loader import MCPBundle
from server import create_app


def _parse_sse(raw: str) -> list[tuple[str, dict[str, Any]]]:
    frames: list[tuple[str, dict[str, Any]]] = []
    for block in raw.strip().split("\n\n"):
        if not block.strip():
            continue
        event, data = "", "{}"
        for line in block.splitlines():
            if line.startswith("event:"):
                event = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data = line.split(":", 1)[1].strip()
        frames.append((event, json.loads(data)))
    return frames


def test_ollama_live_chat_stream() -> None:
    cfg = load_settings()
    if not cfg.model.startswith("ollama:"):
        pytest.skip(f"DEEPAGENT_MODEL is not an ollama model ({cfg.model})")

    ollama_url = (cfg.ollama_base_url or "http://127.0.0.1:11434").rstrip("/")
    try:
        probe = httpx.get(f"{ollama_url}/api/tags", timeout=2.0)
        probe.raise_for_status()
    except Exception:  # noqa: BLE001
        pytest.skip(f"Ollama is not reachable at {ollama_url}")

    app = create_app(cfg, mcp_bundle_override=MCPBundle())
    headers = {"X-Agent-Token": cfg.api_token} if cfg.api_token else {}

    with TestClient(app) as client:
        res = client.post(
            "/api/chat/stream",
            headers=headers,
            json={"thread_id": "pytest-ollama-live", "message": "Say hello in one sentence."},
        )
        assert res.status_code == 200
        frames = _parse_sse(res.text)
        errors = [d for e, d in frames if e == "error"]
        assert not errors, f"Stream returned error(s): {errors}"
        reply = "".join(d.get("text", "") for e, d in frames if e == "token").strip()
        assert reply, "Expected non-empty streamed token reply from Ollama"
        assert frames[-1] == ("done", {"thread_id": "pytest-ollama-live"})
