# Phased Implementation Plan: Standalone Live / Realtime Voice-to-Text (`onnx-community/whisper-base`)

## 1. Engineering Constraints & Isolation Rules
All live-mode implementation and test code must strictly follow these rules:

- **Zero modifications to existing files:** `index.html`, `styles.css`, `src/config.js`, `src/audio-capture.js`, `src/whisper-worker.js`, `src/whisper-client.js`, `src/ui.js`, `src/app.js`, and `tests/phase1–4` must remain completely untouched.
- **Reuse without coupling:** Directly import existing modules (`src/config.js`, `src/whisper-client.js`, `styles.css`, `tests/test-runner.js`) as read-only dependencies.
- **100% Vanilla HTML / CSS / ES Modules:** Zero backend, zero build tools, zero frameworks, zero Node.js test runners. Must work on `localhost` and GitHub Pages (`/<repo>/` relative paths).
- **Strict file size limit:** Every new source and test file must be **≤ 200 lines of code**.
- **Strict separation of concerns:**
  - `pcm-worklet.js` & `live-audio.js` know nothing about DOM or Whisper.
  - `live-session.js` knows nothing about DOM (only orchestrates audio snapshots + `whisper-client.js`).
  - `live-ui.js` knows nothing about audio or Whisper.
  - Only `live-app.js` wires all live modules together.

---

## 2. How Live Mode Works (Hybrid Rolling + Pause-Commit)
Because Whisper processes audio windows rather than frame-by-frame phonemes, this implementation combines two complementary mechanisms (matching how browser Whisper playgrounds like `ai.hjlabs.in` achieve live dictation across both WebGPU and WASM):

1. **Continuous 16 kHz Capture (`AudioWorkletNode`):** Streams live mic frames in real time, downsampling hardware audio (e.g., 48 kHz) to 16 kHz mono PCM while computing live RMS volume.
2. **Rolling Interim Preview:** While speaking, whenever `whisper-client.js` is idle and new speech audio (≥ 0.4s) has accumulated, a copy of the active utterance buffer is transcribed and displayed as **interim text** (fast on WebGPU, periodic on WASM without ever queueing backlogs).
3. **Silence / Max-Window Commit:** When RMS drops below the speech threshold for ~800 ms (or the active utterance reaches 12s), the active buffer is finalized, transcribed once more if needed, appended to **committed text**, and the active buffer resets cleanly for the next phrase.

---

## 3. Target File Architecture (New Files Only)

```text
/
├── live.html                         # (~75 lines)  Standalone Live STT entry page
├── live.css                          # (~55 lines)  Minimal live-only styles (extends styles.css)
├── src-live/
│   ├── pcm-worklet.js                # (~35 lines)  AudioWorkletProcessor forwarding raw mic frames
│   ├── live-audio.js                 # (~145 lines) Real-time 16 kHz downsampler, RMS meter & VAD buffer
│   ├── live-session.js               # (~140 lines) Rolling interim + pause-commit loop over whisper-client.js
│   ├── live-ui.js                    # (~155 lines) Pure DOM controller for live.html (meter, committed + interim)
│   └── live-app.js                   # (~135 lines) Thin orchestrator + startup WebGPU/WASM detection
└── tests/
    ├── live-phase1-audio.test.html   # (~150 lines) Automated Phase 1 browser tests
    ├── live-phase2-session.test.html # (~160 lines) Automated Phase 2 browser tests
    └── live-phase3-app.test.html     # (~165 lines) Automated Phase 3 UI, integration & line-count audit
```

**Reused untouched files:** `styles.css`, `src/config.js`, `src/whisper-client.js`, `src/whisper-worker.js`, `tests/test-runner.js`.

---

## 4. Independently Evaluable Phases

### Live Phase 1 — Continuous Audio Stream, Downsampler & RMS VAD ✅ DONE
**Files:** `src-live/pcm-worklet.js`, `src-live/live-audio.js`, `tests/live-phase1-audio.test.html`

**Scope:**
- Implement `src-live/pcm-worklet.js`: minimal `AudioWorkletProcessor` posting mono `Float32Array` chunks to the main thread.
- Implement `src-live/live-audio.js`:
  - `downsampleLinear(samples, inputRate, targetRate = 16000)` → real-time 16 kHz `Float32Array`.
  - `computeRms(samples)` → normalized energy level (`0..1`).
  - `createUtteranceBuffer(options)` → pure testable VAD state machine tracking speech start, silence duration commit (`silenceMs = 800`), max-window commit (`maxWindowSec = 12`), `getSnapshot()`, and `flush()`.
  - `createLiveAudio(deps?)` → wraps `getUserMedia` + `AudioContext` + `AudioWorkletNode`, emits `onLevel(rms)` and `onCommit(pcm)`, exposes `start()`, `stop()`, `getSnapshot()`, `isActive()`, and releases all tracks/contexts cleanly.

**Automated Evaluation (`tests/live-phase1-audio.test.html`):**
- [x] `downsampleLinear()` accurately converts 48 kHz sine waves to 16 kHz (length and RMS verified).
- [x] `computeRms()` returns `0` for silence and accurate amplitude for a known tone.
- [x] `createUtteranceBuffer()` ignores pure silence, buffers active speech, triggers `onCommit` after configured silence duration, and forces commit on `maxWindowSec`.
- [x] `createLiveAudio()` with mocked `mediaDevices`/`AudioContext` starts, feeds frames, flushes remaining speech on `stop()`, and stops all microphone tracks.
- [x] Optional manual button to watch real microphone RMS level live.

---

### Live Phase 2 — Live Transcription Session Engine ✅ DONE
**Files:** `src-live/live-session.js`, `tests/live-phase2-session.test.html`

**Scope:**
- Implement `createLiveSession({ client, audio, optionsProvider, callbacks, config? })`:
  - Reuses `createWhisperClient()` without any changes to `whisper-client.js` or `whisper-worker.js`.
  - Runs periodic rolling transcription loop (`pollIntervalMs = 700`) while active:
    - Skips tick if `client.isBusy()` (prevents queue buildup on WASM).
    - Skips tick if snapshot duration < `minSpeechSec` (0.4s) or hasn't grown since last pass.
    - Updates `interim` text via `callbacks.onUpdate({ committed, interim, elapsedMs })`.
  - Handles `audio.onCommit(pcm)`: queues final transcription for the finished phrase, appends to `committed`, clears `interim`, and emits `onUpdate`.
  - `stop()`: stops mic capture, flushes any remaining buffered speech, awaits pending pass, and resolves cleanly.
  - `reset()`: clears committed and interim text.

**Automated Evaluation (`tests/live-phase2-session.test.html`):**
- [x] Unit tests (mocked `client` + mocked `audio`):
  - Rolling poll produces interim updates while speaking.
  - Skips overlapping ticks when `client.isBusy() === true` (no concurrent worker calls).
  - Silence commit appends text to `committed` and clears `interim`.
  - `stop()` flushes final speech buffer cleanly.
  - Worker error emits `onError` without crashing the session.
- [x] Real-worker integration test: connects `createLiveSession` to real `createWhisperClient()` and verifies a committed 1s 16 kHz PCM utterance completes cleanly.

---

### Live Phase 3 — Standalone Live UI, App Wiring & Audit ✅ DONE
**Files:** `live.html`, `live.css`, `src-live/live-ui.js`, `src-live/live-app.js`, `tests/live-phase3-app.test.html`

**Scope:**
- Build `live.html` + `live.css` (extending `styles.css`):
  - Status badge, startup-detected backend badge (`WEBGPU` / `WASM`), model progress bar, error banner.
  - Controls: `Load Model`, `Start Live` / `Stop Live`, language selector, task selector, `Copy`, `Clear`.
  - Live microphone volume meter bar.
  - Split transcript display: **Committed text** (solid) + **Interim live text** (muted/italic) + timing metadata.
- Implement `src-live/live-ui.js`: pure DOM controller (imports only `src/config.js`).
- Implement `src-live/live-app.js`: wires `live-ui.js`, `live-audio.js`, `live-session.js`, and `createWhisperClient()`, including startup WebGPU/WASM detection and insecure-context warning.

**Automated Evaluation (`tests/live-phase3-app.test.html`):**
- [x] Mounts real `live.html` fixture and tests all `live-ui.js` states (`idle`, `loading`, `ready`, `live`, `stopping`, `error`), volume meter updates, committed + interim rendering, and `Clear`.
- [x] Tests `live-app.js` orchestration (auto model load → start live → interim updates → commit → stop live + error recovery) with injected fakes.
- [x] Verifies `src-live/live-ui.js` has zero imports from audio/session/whisper modules.
- [x] Fetches every new Live file and asserts **line count ≤ 200** for 100% of files.
