"""FastAPI SSE server exposing /health and /api/chat/stream for Deep Agents."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import secrets
from typing import Any, AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessage, AIMessageChunk, ToolMessage
from pydantic import BaseModel, Field

from agent_factory import build_deep_agent
from config import Settings, load_settings
from mcp_loader import MCPBundle, load_mcp_tools


class ChatStreamRequest(BaseModel):
    """Payload accepted by POST /api/chat/stream."""

    thread_id: str = Field(..., min_length=1, max_length=128)
    message: str = Field(..., min_length=1, max_length=32000)


def format_sse(event: str, data: dict[str, Any]) -> str:
    """Format a single typed Server-Sent Event frame."""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _extract_text(msg: Any) -> str:
    """Extract only plain assistant text, excluding tool messages and tool-call JSON."""
    if isinstance(msg, ToolMessage):
        return ""
    if not isinstance(msg, (AIMessage, AIMessageChunk)):
        return ""
    if getattr(msg, "tool_calls", None) or getattr(msg, "tool_call_chunks", None):
        if isinstance(msg.content, str):
            return ""
    content = msg.content
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [
            block.get("text", "")
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        ]
        return "".join(parts)
    return ""


def _status_events_from_update(
    update: Any,
    inflight: dict[str, tuple[str, str]],
) -> list[dict[str, str]]:
    """Translate LangGraph node updates into tool/subagent start/end status events."""
    events: list[dict[str, str]] = []
    if not isinstance(update, dict):
        return events
    for node_output in update.values():
        if not isinstance(node_output, dict) or "messages" not in node_output:
            continue
        raw_msgs = node_output["messages"]
        msgs = getattr(raw_msgs, "value", raw_msgs)
        if not isinstance(msgs, list):
            msgs = [msgs]
        for msg in msgs:
            if isinstance(msg, AIMessage) and getattr(msg, "tool_calls", None):
                for tc in msg.tool_calls:
                    tc_id = str(tc.get("id") or "")
                    tc_name = str(tc.get("name") or "tool")
                    args = tc.get("args") or {}
                    if tc_name == "task":
                        kind = "subagent"
                        name = str(args.get("subagent_type") or "subagent")
                    else:
                        kind = "tool"
                        name = tc_name
                    if tc_id:
                        inflight[tc_id] = (kind, name)
                    events.append({"kind": kind, "name": name, "state": "start"})
            elif isinstance(msg, ToolMessage):
                tc_id = str(getattr(msg, "tool_call_id", "") or "")
                kind, name = inflight.pop(tc_id, ("tool", str(msg.name or "tool")))
                events.append({"kind": kind, "name": name, "state": "end"})
    return events


def create_app(
    settings: Settings | None = None,
    *,
    agent_override: Any = None,
    mcp_bundle_override: MCPBundle | None = None,
) -> FastAPI:
    """Create and wire the FastAPI application (supports test overrides)."""
    cfg = settings or load_settings()
    thread_locks: dict[str, asyncio.Lock] = {}

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        bundle = (
            mcp_bundle_override
            if mcp_bundle_override is not None
            else await load_mcp_tools(cfg.mcp_config_path, cfg.mcp_server_timeout)
        )
        app.state.mcp_bundle = bundle
        app.state.agent = (
            agent_override
            if agent_override is not None
            else build_deep_agent(cfg, mcp_tools=bundle.tools)
        )
        yield

    app = FastAPI(title="Voice Deep Agent Backend", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.allowed_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "X-Agent-Token"],
    )

    @app.middleware("http")
    async def allow_private_network(request: Request, call_next: Any) -> Any:
        response = await call_next(request)
        if (
            request.headers.get("access-control-request-private-network") == "true"
            and "access-control-allow-origin" in response.headers
        ):
            response.headers["Access-Control-Allow-Private-Network"] = "true"
        return response

    def _require_token(request: Request) -> None:
        if not cfg.api_token:
            return
        supplied = request.headers.get("X-Agent-Token", "")
        if not supplied or not secrets.compare_digest(supplied, cfg.api_token):
            raise HTTPException(status_code=401, detail="Unauthorized")

    @app.get("/health")
    async def health() -> dict[str, Any]:
        bundle: MCPBundle = app.state.mcp_bundle
        return {
            "status": "ok",
            "model": cfg.model,
            "mcp_tools_count": len(bundle.tools),
        }

    @app.post("/api/chat/stream")
    async def chat_stream(payload: ChatStreamRequest, request: Request) -> StreamingResponse:
        _require_token(request)
        lock = thread_locks.setdefault(payload.thread_id, asyncio.Lock())

        async def event_stream() -> AsyncIterator[str]:
            inflight: dict[str, tuple[str, str]] = {}
            async with lock:
                try:
                    stream = app.state.agent.astream(
                        {"messages": [("user", payload.message)]},
                        config={"configurable": {"thread_id": payload.thread_id}},
                        stream_mode=["messages", "updates"],
                    )
                    async for mode, chunk in stream:
                        if await request.is_disconnected():
                            return
                        if mode == "updates":
                            for ev in _status_events_from_update(chunk, inflight):
                                yield format_sse("status", ev)
                        elif mode == "messages":
                            msg = chunk[0] if isinstance(chunk, tuple) else chunk
                            text = _extract_text(msg)
                            if text:
                                yield format_sse("token", {"text": text})
                    yield format_sse("done", {"thread_id": payload.thread_id})
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001
                    yield format_sse("error", {"message": str(exc)[:300]})

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return app


app = create_app()
