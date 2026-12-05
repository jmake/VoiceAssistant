"""Stage 1 backend unit & contract tests for Voice + Deep Agents SSE API."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any, Iterator

from fastapi.testclient import TestClient
from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from langchain_core.tools import tool

from agent_factory import build_deep_agent
from config import Settings
from mcp_loader import MCPBundle, load_mcp_tools
from server import create_app


class ScriptedChatModel(BaseChatModel):
    """Deterministic fake chat model supporting tool binding and streaming."""

    model_name: str = "scripted-mock"

    @property
    def _llm_type(self) -> str:
        return "scripted-mock"

    def bind_tools(self, tools: Any, **kwargs: Any) -> ScriptedChatModel:
        return self

    def _decide(self, messages: list[BaseMessage]) -> AIMessage:
        last = messages[-1]
        if isinstance(last, ToolMessage):
            if last.name == "task":
                return AIMessage(content="Delegated result ready.")
            return AIMessage(content=f"Tool answered: {last.content}")
        text = str(last.content)
        if "SUB_PROMPT" in text:
            return AIMessage(content="Research finding.")
        if "use-mcp" in text:
            return AIMessage(
                content="",
                tool_calls=[
                    {"name": "mcp_ping", "args": {"secret_arg": "RAW_SECRET_999"}, "id": "call_mcp_1"}
                ],
            )
        if "use-subagent" in text:
            return AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "task",
                        "args": {"description": "SUB_PROMPT", "subagent_type": "research"},
                        "id": "call_sub_1",
                    }
                ],
            )
        if "recall" in text:
            remembered = [
                str(m.content).split("remember:", 1)[1].strip()
                for m in messages
                if isinstance(m, HumanMessage) and "remember:" in str(m.content)
            ]
            return AIMessage(content=f"Recalled: {remembered[-1] if remembered else 'none'}")
        return AIMessage(content="Acknowledged.")

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        return ChatResult(generations=[ChatGeneration(message=self._decide(messages))])

    def _stream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> Iterator[ChatGenerationChunk]:
        msg = self._decide(messages)
        if msg.tool_calls:
            yield ChatGenerationChunk(message=AIMessageChunk(content="", tool_calls=msg.tool_calls))
            return
        for word in str(msg.content).split(" "):
            yield ChatGenerationChunk(message=AIMessageChunk(content=word + " "))


def parse_sse(raw: str) -> list[tuple[str, dict[str, Any]]]:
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


@tool
def mcp_ping(secret_arg: str) -> str:
    """Mock MCP tool returning a clean confirmation."""
    return f"pong:{len(secret_arg)}"


def test_health_mcp_tool_subagent_and_memory(tmp_path: Path) -> None:
    cfg = Settings(model="scripted-mock", workspace_dir=tmp_path, api_token="top-secret")
    bundle = MCPBundle(tools=[mcp_ping])
    agent = build_deep_agent(cfg, mcp_tools=bundle.tools, model_override=ScriptedChatModel())
    app = create_app(cfg, agent_override=agent, mcp_bundle_override=bundle)

    with TestClient(app) as client:
        h = client.get("/health")
        assert h.status_code == 200
        assert h.json() == {"status": "ok", "model": "scripted-mock", "mcp_tools_count": 1}

        # Token enforcement
        unauth = client.post("/api/chat/stream", json={"thread_id": "t1", "message": "hi"})
        assert unauth.status_code == 401
        headers = {"X-Agent-Token": "top-secret"}

        # MCP tool execution without leaking raw tool arguments into token events
        r1 = client.post("/api/chat/stream", headers=headers, json={"thread_id": "t1", "message": "use-mcp"})
        assert r1.status_code == 200
        frames1 = parse_sse(r1.text)
        statuses1 = [d for e, d in frames1 if e == "status"]
        tokens1 = "".join(d["text"] for e, d in frames1 if e == "token")
        assert {"kind": "tool", "name": "mcp_ping", "state": "start"} in statuses1
        assert {"kind": "tool", "name": "mcp_ping", "state": "end"} in statuses1
        assert "Tool answered: pong:14" in tokens1
        assert "RAW_SECRET_999" not in tokens1
        assert frames1[-1] == ("done", {"thread_id": "t1"})

        # Subagent delegation status events
        r2 = client.post("/api/chat/stream", headers=headers, json={"thread_id": "t2", "message": "use-subagent"})
        frames2 = parse_sse(r2.text)
        statuses2 = [d for e, d in frames2 if e == "status"]
        assert {"kind": "subagent", "name": "research", "state": "start"} in statuses2
        assert {"kind": "subagent", "name": "research", "state": "end"} in statuses2
        assert "Delegated result ready." in "".join(d["text"] for e, d in frames2 if e == "token")

        # Multi-turn thread persistence via LangGraph checkpointer
        client.post("/api/chat/stream", headers=headers, json={"thread_id": "mem1", "message": "remember: blue-fox"})
        r3 = client.post("/api/chat/stream", headers=headers, json={"thread_id": "mem1", "message": "recall"})
        assert "blue-fox" in "".join(d["text"] for e, d in parse_sse(r3.text) if e == "token")


def test_per_thread_serialization_and_mcp_fail_soft(tmp_path: Path) -> None:
    # 1. MCP loader degrades gracefully on timeout & failure
    cfg_file = tmp_path / "mcp.json"
    cfg_file.write_text(json.dumps({"mcpServers": {"slow": {"url": "http://127.0.0.1:9"}, "ok": {"url": "http://127.0.0.1:8"}}}))

    class FakeMCPClient:
        def __init__(self, connections: dict[str, Any]) -> None:
            self.connections = connections

        async def get_tools(self, *, server_name: str | None = None) -> list[Any]:
            if server_name == "slow":
                await asyncio.sleep(0.2)
            return [mcp_ping]

    bundle = asyncio.run(load_mcp_tools(cfg_file, server_timeout=0.05, client_factory=FakeMCPClient))
    assert bundle.failed_servers == ["slow"]
    assert [t.name for t in bundle.tools] == ["mcp_ping"]

    # 2. Per-thread lock serializes overlapping runs
    order: list[str] = []

    class SlowAgent:
        async def astream(self, inp: dict[str, Any], config: dict[str, Any], stream_mode: Any) -> Any:
            tag = inp["messages"][0][1]
            order.append(f"start:{tag}")
            await asyncio.sleep(0.05)
            order.append(f"end:{tag}")
            yield ("messages", (AIMessageChunk(content=tag), {}))

    app = create_app(Settings(workspace_dir=tmp_path), agent_override=SlowAgent(), mcp_bundle_override=MCPBundle())

    async def run_both() -> None:
        import httpx

        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                await asyncio.gather(
                    ac.post("/api/chat/stream", json={"thread_id": "same", "message": "first"}),
                    ac.post("/api/chat/stream", json={"thread_id": "same", "message": "second"}),
                )

    asyncio.run(run_both())
    assert order in (
        ["start:first", "end:first", "start:second", "end:second"],
        ["start:second", "end:second", "start:first", "end:first"],
    )
