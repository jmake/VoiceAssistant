# Implementation Plan: 100% Automated CI/CD & Realtime Testing

## 1. Objectives & Constraints
- **100% Automatic (zero manual steps):** One command (`./ci/run.sh`) works identically on a local machine and inside GitHub Actions.
- **Zero edits to the vanilla HTML app:** `index.html`, `standard.html`, `live.html`, `src/*`, `src-live/*`, and `tests/*.test.html` remain untouched.
- **Repo root stays pure vanilla HTML:** All CI dependencies (`package.json`, `node_modules`, generated audio cache) are isolated inside `ci/`.
- **Strict file size limit:** Every CI script and config file is **≤ 200 lines**.

---

## 2. Architecture & File Layout

```text
/
├── .gitignore                        # Ignores ci/node_modules/ and ci/.cache/
├── .github/
│   └── workflows/
│       └── ci.yml                    # GitHub Actions workflow calling ./ci/run.sh
└── ci/
    ├── package.json                  # Isolated Playwright dependency
    ├── server.mjs                    # Built-in Node HTTP static server on ephemeral port (127.0.0.1:0)
    ├── fixture.mjs                   # Auto-generates 16 kHz mono speech WAV + 1.5s trailing silence
    ├── run-ci.mjs                    # Headless Chromium runner (all 7 HTML suites + Realtime E2E + Landing)
    └── run.sh                        # Single entrypoint for both local & GitHub Actions
```

---

## 3. Automated Verification Stages

### Stage 1 — Automatic Speech Fixture Generation (`ci/fixture.mjs`)
1. Checks for a local TTS engine (`espeak-ng`, `espeak`, or macOS `say`).
2. Synthesizes `"hello world, testing live speech recognition"` into a raw WAV, resamples to **16 kHz mono 16-bit PCM**, normalizes RMS (~0.18), prepends 0.4s silence (pre-roll), and appends **1.8s trailing silence** (guarantees RMS VAD silence-commit triggers reliably).
3. If no TTS binary is installed locally, automatically falls back to a synthesized speech-band modulated WAV so the full live audio pipeline still runs end-to-end (with keyword assertions enabled whenever TTS is present, including GitHub Actions).

### Stage 2 — Existing Vanilla HTML Test Suites (7 pages)
Opens all 7 existing browser suites in a single shared headless Chromium context (so `onnx-community/whisper-base` is downloaded once and cached via Cache API across suites):
- `/tests/phase1-audio.test.html`
- `/tests/phase2-whisper.test.html`
- `/tests/phase3-ui.test.html`
- `/tests/phase4-integration.test.html`
- `/tests/live-phase1-audio.test.html`
- `/tests/live-phase2-session.test.html`
- `/tests/live-phase3-app.test.html`

Waits for `.test-summary[data-status]` and fails CI if any suite reports `fail` or throws an uncaught page error.

### Stage 3 — Tabbed Landing Page E2E (`/index.html`)
- Verifies default active tab is **Live (Realtime)** (`aria-selected="true"`) and iframe loads `./live.html`.
- Verifies startup `Backend:` badge resolves to `WEBGPU` or `WASM`.
- Switches to **Recording & Upload** tab and verifies iframe switches to `./standard.html`.
- Clicks `⚙` button and asserts the `<dialog>` opens with all 7 test links.

### Stage 4 — Full Realtime Live E2E (`/live.html` with Fake Mic)
Launches headless Chromium with:
```text
--use-fake-ui-for-media-stream
--use-fake-device-for-media-stream
--use-file-for-fake-audio-capture=<ci/.cache/speech-hello.wav>
```
1. Opens `/live.html` and clicks **Start Live**.
2. Waits for state to reach `live` (auto-loading `onnx-community/whisper-base`).
3. Verifies live microphone volume meter rises above `0%` (confirms real `getUserMedia` → `AudioWorkletNode` → `downsampleLinear` → `computeRms` flow).
4. Waits for RMS VAD pause-commit to populate `[data-role="committed"]` (asserting expected words `/hello|world|testing|speech/i` when TTS fixture is used).
5. Clicks **Stop Live** and asserts clean transition back to `ready` with mic meter reset to `0%`.

---

## 4. Usage
- **Full local run:** `./ci/run.sh`
- **Realtime + Landing only (fast local check):** `./ci/run.sh --realtime-only`
- **GitHub Actions:** Runs automatically on `push`, `pull_request`, and manual `workflow_dispatch`.
