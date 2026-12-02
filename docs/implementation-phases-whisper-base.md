# Phased Implementation Plan: Vanilla HTML Voice-to-Text (`onnx-community/whisper-base`)

## 1. Programming Style & Engineering Constraints
All application and test code must strictly follow these rules:

- **100% Vanilla HTML / CSS / ES Modules:** Zero backend, zero build tools, zero Node.js test runners, zero frameworks. Everything — including automated tests — runs directly in the browser via native `<script type="module">`.
- **Strict file size limit:** Every file (`.html`, `.css`, `.js`, including test files) must be **≤ 200 lines of code**.
- **High modularity & reusability:** Each module has a single responsibility and a minimal public API so it can be reused or replaced independently.
- **Strict separation of concerns:**
  - `audio-capture.js` knows nothing about DOM or Whisper.
  - `whisper-worker.js` and `whisper-client.js` know nothing about DOM or microphone APIs.
  - `ui.js` knows nothing about audio processing or ML inference.
  - Only `app.js` wires modules together.
- **Centralized configuration:** Model ID, CDN URL, sample rate, quantization presets, and languages live in `src/config.js`.
- **Clean async & memory management:** Use `async/await`, explicit cleanup of media tracks and `AudioContext`s, and transferable `ArrayBuffer`s when posting audio to the worker.
- **Only external dependency:** `@huggingface/transformers` imported from CDN inside `src/whisper-worker.js`.

---

## 2. Target File Architecture

```text
/
├── index.html                        # (~90 lines)  Main app HTML shell
├── styles.css                        # (~130 lines) Standalone minimal styling
├── src/
│   ├── config.js                     # (~40 lines)  Central constants & presets
│   ├── audio-capture.js              # (~120 lines) Mic recording, file decode, 16 kHz mono PCM resampling
│   ├── whisper-worker.js             # (~120 lines) Module Web Worker (WebGPU + WASM fallback, chunked inference)
│   ├── whisper-client.js             # (~110 lines) Reusable Promise/event client wrapping whisper-worker.js
│   ├── ui.js                         # (~130 lines) Pure DOM state controller & event bindings
│   └── app.js                        # (~110 lines) Thin orchestrator connecting all modules
└── tests/
    ├── test-runner.js                # (~80 lines)  Tiny vanilla browser test runner (PASS/FAIL UI)
    ├── index.html                    # (~70 lines)  Master dashboard linking/running all phase tests
    ├── phase1-audio.test.html        # (~140 lines) Automated Phase 1 browser tests
    ├── phase2-whisper.test.html      # (~150 lines) Automated Phase 2 browser tests
    ├── phase3-ui.test.html           # (~140 lines) Automated Phase 3 browser tests
    ├── phase4-integration.test.html  # (~150 lines) Automated Phase 4 browser tests
    └── phase5-audit.test.html        # (~140 lines) Automated line-count, boundary & negative-path audit
```

---

## 3. Automated Testing Strategy (100% Vanilla HTML)
- `tests/test-runner.js` provides `test(name, fn)`, `assertEqual`, `assertTrue`, `assertThrows`, and auto-renders a green/red **PASS / FAIL** report in the browser DOM on page load.
- Every phase is considered complete only when its corresponding `tests/phaseN-*.test.html` passes all automated assertions in the browser.

---

## 4. Independently Evaluable Phases

### Phase 1 — Test Runner, Config & Audio Capture ✅ DONE
**Files:** `tests/test-runner.js`, `src/config.js`, `src/audio-capture.js`, `tests/phase1-audio.test.html`

**Scope:**
- Build `tests/test-runner.js` reusable browser assertion runner.
- Define centralized constants in `src/config.js` (`MODEL_ID`, `TRANSFORMERS_CDN`, `TARGET_SAMPLE_RATE = 16000`, WebGPU/WASM dtype presets, chunk/stride values, languages).
- Implement `AudioCapture` (`src/audio-capture.js`):
  - `start()` / `stop()` using `getUserMedia` + `MediaRecorder` with automatic track cleanup.
  - `decodeAudioFile(file)` & `decodeAudioBuffer(arrayBuffer)` outputting 16 kHz mono `Float32Array`.

**Automated Evaluation (`tests/phase1-audio.test.html`):**
- [x] Asserts all required keys and types in `src/config.js`.
- [x] Synthesizes an in-memory 48 kHz stereo 440 Hz WAV `File` → calls `decodeAudioFile()` → asserts output is `Float32Array`, sample count matches `duration * 16000` (within tolerance), and RMS > 0.
- [x] Tests stereo-to-mono downmixing accuracy on synthetic channel buffers.
- [x] Injects mock `mediaDevices`/`MediaRecorder` to verify `start()`/`stop()` lifecycle, track `.stop()` cleanup, and error propagation on denied permissions.
- [x] Manual optional button in the same page for live microphone sanity check.

---

### Phase 2 — Whisper Worker & Client API ✅ DONE
**Files:** `src/whisper-worker.js`, `src/whisper-client.js`, `tests/phase2-whisper.test.html`

**Scope:**
- Implement `src/whisper-worker.js`:
  - Import `@huggingface/transformers@3` from CDN.
  - Detect WebGPU (`navigator.gpu`); initialize WebGPU (`encoder_model: 'fp32'`, `decoder_model_merged: 'q4'`) with automatic fallback to WASM (`q8`).
  - Emit download progress messages (`{ type: 'progress', ... }`).
  - Run chunked transcription (`chunk_length_s: 30`, `stride_length_s: 5`) with language & task options.
- Implement `WhisperClient` (`src/whisper-client.js`):
  - `load(onProgress)` → resolves `{ device, modelId }`.
  - `transcribe(pcmFloat32, options)` → transfers `pcmFloat32.buffer`, resolves `{ text, elapsedMs }`.
  - `dispose()` → cleanly terminates worker.

**Automated Evaluation (`tests/phase2-whisper.test.html`):**
- [x] Automated unit tests (mocked Worker): asserts `load()` progress events, `transcribe()` transferable buffer handoff, concurrent-call rejection, and worker error propagation.
- [x] Automated real-worker integration test: loads real `onnx-community/whisper-base`, asserts progress callbacks fire, asserts active device is `'webgpu'` or `'wasm'`, and transcribes a synthesized/test 16 kHz `Float32Array` without crashing.

---

### Phase 3 — Decoupled UI & Styling ✅ DONE
**Files:** `index.html`, `styles.css`, `src/ui.js`, `tests/phase3-ui.test.html`

**Scope:**
- Build semantic, responsive HTML layout (`index.html`) and minimal CSS (`styles.css`).
- Implement `UIController` (`src/ui.js`) exposing pure DOM methods:
  - `setState(state)` (`idle`, `loading`, `ready`, `recording`, `transcribing`, `error`)
  - `setProgress(percent, label)`
  - `setDevice(device)`
  - `setTranscript(text, elapsedMs)`
  - `showError(message)`
  - Callback bindings: `onLoad`, `onRecordToggle`, `onFileSelect`, `onCopy`, `onClear`.

**Automated Evaluation (`tests/phase3-ui.test.html`):**
- [x] Mounts UI fixture in DOM and instantiates `UIController`.
- [x] Automatically transitions through every state and asserts exact button `disabled` states, labels, and status text.
- [x] Asserts `setProgress(42)` updates progress bar width/value accurately.
- [x] Asserts `setTranscript()` + clicking `Clear` empties output.
- [x] Fetches `src/ui.js` source text and asserts zero imports from `audio-capture.js` or `whisper-client.js`.

---

### Phase 4 — End-to-End Integration ✅ DONE
**Files:** `src/app.js`, `tests/phase4-integration.test.html`

**Scope:**
- Wire `UIController`, `AudioCapture`, and `WhisperClient` in `src/app.js`:
  - Lazy or explicit model load before transcription.
  - Record → stop → resample → transcribe → render transcript & elapsed time.
  - File upload → decode → transcribe → render transcript.
  - Concurrency guard preventing overlapping recordings/transcriptions.

**Automated Evaluation (`tests/phase4-integration.test.html`):**
- [x] Automated orchestration tests (injected fake `AudioCapture` + `WhisperClient` + real `UIController`):
  - Full record → stop → transcribe → transcript rendered flow.
  - File upload → transcribe → transcript rendered flow.
  - Concurrency guard blocks double-clicks while transcribing.
  - Error in audio or worker restores UI cleanly without stuck disabled buttons.
- [x] Automated real-pipeline test: feeds an in-memory WAV `File` through real `AudioCapture` + real `WhisperClient` into `app.js` and asserts completion.

---

### Phase 5 — Hardening, Master Runner & Automated Audit — NOT IMPLEMENTED (Optional)
**Files:** `tests/index.html`, `tests/phase5-audit.test.html` (plus any hardening fixes across existing files)

**Scope:**
- Harden edge cases: denied mic permission, insecure context (`file://` warning), invalid audio file decoding, empty/short recordings (< 0.2s), WebGPU failure fallback.
- Build `tests/index.html` dashboard linking all phase test suites.

**Automated Evaluation (`tests/phase5-audit.test.html`):**
- [ ] Fetches every project file (`.html`, `.css`, `.js`) and asserts **line count ≤ 200** for 100% of files.
- [ ] Asserts architectural isolation rules (no forbidden cross-module imports).
- [ ] Runs automated negative-path tests: invalid file bytes, empty `Float32Array`, denied mic mock, and worker crash recovery.
- [ ] All previous phase suites (`phase1` through `phase4`) pass 100%.
