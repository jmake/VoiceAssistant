# Implementation Plan: Live Voice Streaming + LangChain Deep Agents

## 1. Objectives & Constraints
- **Zero edits to existing STT core:** `standard.html`, `live.html`, `src/*`, `src-live/*`, and all 7 existing `tests/*.test.html` remain untouched (100% backward-compatible with `./ci/run.sh`).
- **Browser-side STT stays local:** Reuse `src-live/live-audio.js`, `src-live/live-session.js`, and `src/whisper-client.js` directly via ES module imports. Only finalized text crosses the network—no raw audio streaming to Python.
- **Full Deep Agents capabilities:** Backend supports custom Python `@tool`s, built-in filesystem/todo middleware, delegated `subagents`, and MCP servers via `langchain-mcp-adapters`, with persistent `thread_id` checkpointing.
- **Isolated Python dependencies:** All Python dependencies (`pyproject.toml`, `.venv`, MCP config) live inside `agent-backend/`.
- **Strict file size limit:** Every new frontend, backend, and test file is **≤ 200 lines**.

---

## 2. Architecture & File Layout

```text
/
├── agent.html                                # Standalone Voice + Deep Agent UI (optional 3rd tab in index.html)
├── agent.css                                 # Styles for chat stream, tool/subagent pills, and TTS controls
├── src-agent/
│   ├── voice-bridge.js                       # Wraps createLiveAudio + createLiveSession; extracts committed deltas
│   ├── agent-client.js                       # SSE client (POST /api/chat/stream) + AbortController + queue/cancel
│   ├── tts-player.js                         # Optional browser speechSynthesis output + mic mute while speaking
│   ├── agent-ui.js                           # Decoupled UI controller (transcript, tool/subagent activity, replies)
│   └── agent-app.js                          # Composition root wiring voice-bridge, agent-client, tts-player, agent-ui
├── agent-backend/
│   ├── pyproject.toml                        # Isolated Python deps (deepagents, langchain-mcp-adapters, fastapi, uvicorn)
│   ├── config.py                             # Env settings (model ID, MCP server JSON path, workspace dir, CORS)
│   ├── mcp_loader.py                         # Async MultiServerMCPClient loader -> LangChain tool list
│   ├── agent_factory.py                      # create_deep_agent(model, tools, subagents, checkpointer)
│   ├── server.py                             # FastAPI app: GET /health, POST /api/chat/stream (SSE)
│   ├── run.sh                                # Single entrypoint: creates .venv, installs deps, starts uvicorn
│   └── tests/
│       └── test_stream_api.py                # pytest: agent wiring, tool/subagent SSE filtering, thread persistence
└── tests/
    └── agent-phase1-bridge.test.html         # Browser unit tests (delta extraction, SSE parser, AbortController, ≤200 LOC audit)
```

### Runtime Data Flow
```text
Mic (PCM) -> live-audio.js (VAD, silenceMs=1500) -> live-session.js (Whisper STT)
  -> voice-bridge.js (committed text delta)
  --HTTP POST + SSE { thread_id, message }--> agent-backend/server.py (FastAPI)
  -> Deep Agent (LangGraph checkpointer + tools + subagents + MCPs)
  --SSE events: status | token | done | error--> agent-client.js
  -> agent-ui.js (tool/subagent badges + streamed answer) + optional tts-player.js
```

---

## 3. Implementation Phases

### Phase 1 — Deep Agent Python Backend (`agent-backend/`) ✅ DONE
1. **`config.py`:** Read `DEEPAGENT_MODEL` (e.g., `google_genai:gemini-2.5-pro` or `anthropic:claude-sonnet-4-5`), `AGENT_WORKSPACE_DIR`, `MCP_CONFIG_PATH`, `ALLOWED_ORIGINS`, and `AGENT_API_TOKEN` (enforced via `X-Agent-Token` when set).
2. **`mcp_loader.py`:** Load configured stdio/HTTP MCP servers via `langchain_mcp_adapters.client.MultiServerMCPClient` during FastAPI lifespan startup with per-server timeouts and fail-soft warning logging so one unreachable server degrades gracefully without blocking boot (graceful no-op if no MCP config is provided).
3. **`agent_factory.py`:** Build the agent with `create_deep_agent(...)`:
   - Pass custom Python tools + MCP tools into `tools=[...]`.
   - Register specialized `subagents=[...]` (e.g., `research`, `coder`).
   - Attach a LangGraph checkpointer (`MemorySaver` default; `SqliteSaver` optional) keyed by `thread_id`.
4. **`server.py`:**
   - Bind strictly to `127.0.0.1` and validate `X-Agent-Token` on `POST /api/chat/stream` when `AGENT_API_TOKEN` is configured.
   - `GET /health` → `{ status, model, mcp_tools_count }`.
   - `POST /api/chat/stream` → accepts `{ thread_id, message }`, guards each `thread_id` with an `asyncio.Lock`, checks `await request.is_disconnected()` inside `agent.astream(..., stream_mode=["messages", "updates"])` to stop in-flight work on client cancel, and emits typed SSE events:
     - `event: status` → `{ kind: "tool" | "subagent", name, state: "start" | "end" }`
     - `event: token` → `{ text }` (final assistant text only; excludes raw tool-call JSON)
     - `event: done` → `{ thread_id }`
     - `event: error` → `{ message }`

### Phase 2 — Browser Voice Bridge & SSE Client (`src-agent/`) ✅ DONE
1. **`voice-bridge.js`:**
   - Reuses `createLiveAudio({ bufferOptions: { silenceMs: 1500 } })` and `createLiveSession(...)` with **zero edits** to `src-live/*`.
   - Tracks `prevCommitted` inside `callbacks.onUpdate` and emits `onUtterance(delta)` only when `committed` grows (plus an optional push-to-talk / manual send mode).
   - Suppresses mic commits while TTS is speaking and for a ~`500ms` post-TTS cooldown window to prevent delayed Whisper echo commits.
2. **`agent-client.js`:**
   - Streams `POST /api/chat/stream` using `fetch` + `ReadableStream` SSE parser (forwarding `X-Agent-Token` when configured).
   - Manages concurrency via `AbortController` with configurable policy (`queue` next utterance vs. `interrupt` in-flight turn).
3. **`tts-player.js` (Optional Voice Output):**
   - Strips markdown/code blocks, buffers streamed `token` events into complete sentences, flushes any trailing text on the `done` SSE event, and plays via `window.speechSynthesis`.
   - Exposes `onSpeakingChange(bool)` for echo suppression and calls `speechSynthesis.cancel()` immediately on **Cancel Turn** and **Mute**.

### Phase 3 — Voice Agent UI (`agent.html`, `agent.css`, `src-agent/agent-ui.js`, `src-agent/agent-app.js`) ✅ DONE
1. Reuse the visual language of `live.html`: status/device badges, mic level meter, Start/Stop Live button, and committed/interim transcript strip.
2. Add conversation feed showing:
   - User utterances (committed voice or text fallback input).
   - Live tool & sub-agent activity badges (from `status` events).
   - Streamed assistant responses (from `token` events) + Cancel Turn & TTS Mute toggles.
3. *(Optional)* Add a 3rd tab `Voice Agent` (`data-src="./agent.html"`) in `index.html` while keeping `Live (Realtime)` as the default active tab so existing CI Stage 3 stays green.

---

## 4. Automated Verification Stages

### Stage 1 — Backend Unit & Contract Tests (`pytest`) ✅ DONE
- Mock the chat model and verify `POST /api/chat/stream` emits valid `status`, `token`, and `done` SSE frames.
- Assert tool calls, sub-agent delegations, and loaded MCP tools execute without leaking raw tool arguments into `token` events.
- Assert multi-turn memory persists across requests sharing the same `thread_id`, concurrent runs on the same `thread_id` are serialized, `X-Agent-Token` is enforced when configured, and MCP server startup failures degrade gracefully.

### Stage 2 — Browser Unit & Line-Count Audit (`tests/agent-phase1-bridge.test.html`) ✅ DONE
- Unit-test `voice-bridge.js` committed-delta extraction (ignores interim updates, emits exact new utterance, suppresses commits during TTS + cooldown).
- Unit-test `agent-client.js` SSE chunk parsing, `AbortController` cancellation, utterance queuing, and `tts-player.js` markdown stripping / `done` flush.
- Run a line-count audit asserting every file in `src-agent/*` and `agent-backend/*.py` is **≤ 200 lines**.

### Stage 3 — Full Voice-to-Deep-Agent E2E (Playwright + Fake Mic) ✅ DONE
- Start static server + `agent-backend/server.py` (using a deterministic mock LLM/tool fixture in CI).
- Launch headless Chromium with `--use-file-for-fake-audio-capture=<ci/.cache/speech-hello.wav>`.
- Open `/agent.html`, click **Start Live**, wait for Whisper RMS VAD commit → verify `POST /api/chat/stream` fires with transcribed text → assert tool `status` badge and streamed assistant `token` reply render cleanly.

---

## 5. Usage
- **Start Deep Agent backend:** `./agent-backend/run.sh` (listens on `http://127.0.0.1:8000`)
- **Serve frontend:** `npx serve .` or `node ci/server.mjs`, then open `/agent.html`
- **Run backend tests:** `cd agent-backend && .venv/bin/pytest`
- **Run existing STT CI (regression check):** `./ci/run.sh`
