#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v python3 >/dev/null 2>&1; then
  printf 'python3 is required to run agent-backend.\n' >&2
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
  .venv/bin/pip install --upgrade pip
  .venv/bin/pip install -e .
fi

MODEL="${DEEPAGENT_MODEL:-ollama:glm-4.7-flash:latest}"
OLLAMA_URL="${OLLAMA_BASE_URL:-http://127.0.0.1:11434}"
OLLAMA_PID=""

cleanup() {
  if [ -n "$OLLAMA_PID" ] && kill -0 "$OLLAMA_PID" 2>/dev/null; then
    kill "$OLLAMA_PID" 2>/dev/null || true
    wait "$OLLAMA_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if [[ "$MODEL" == ollama:* ]]; then
  if ! curl -fsS --max-time 2 "${OLLAMA_URL%/}/api/tags" >/dev/null 2>&1; then
    if ! command -v ollama >/dev/null 2>&1; then
      printf 'ollama is required for %s but was not found on PATH.\n' "$MODEL" >&2
      exit 1
    fi
    printf 'Ollama not running; starting `ollama serve`...\n'
    ollama serve >/dev/null 2>&1 &
    OLLAMA_PID=$!
    ready=0
    for _ in $(seq 1 30); do
      if curl -fsS --max-time 2 "${OLLAMA_URL%/}/api/tags" >/dev/null 2>&1; then
        ready=1
        break
      fi
      sleep 0.5
    done
    if [ "$ready" -ne 1 ]; then
      printf 'Ollama failed to become ready at %s.\n' "$OLLAMA_URL" >&2
      exit 1
    fi
  fi
fi

PORT="${AGENT_PORT:-8000}"
.venv/bin/uvicorn server:app --host 127.0.0.1 --port "$PORT"
