# Implementation Plan: Vanilla HTML Voice-to-Text with `whisper.cpp` (WASM)

## 1. Architecture Overview
- **Runtime:** 100% client-side C++ compiled to WebAssembly via Emscripten (`whisper.cpp` WASM build).
- **Model:** Quantized GGML binary (e.g., `ggml-base-q5_1.bin`, ~57 MB, or `ggml-base.en-q5_1.bin`).
- **Execution:** CPU-only via WASM SIMD + pthreads (`SharedArrayBuffer`).
- **Caching:** Manual persistence in browser **IndexedDB** (no built-in Cache API wrapper).
- **Backend required:** None, **but** static host must serve `COOP`/`COEP` headers for multi-threading (or use a Service Worker shim).

---

## 2. Required Assets & File Structure
```text
/
├── index.html             # UI, mic capture, IndexedDB cache, WASM orchestration
├── coi-serviceworker.js   # Optional: injects COOP/COEP headers on static hosts (e.g. GitHub Pages)
├── wasm/
│   ├── libmain.js         # Emscripten JS glue (built from whisper.cpp examples/whisper.wasm)
│   ├── libmain.worker.js  # Emscripten pthread worker
│   └── libmain.wasm       # Compiled whisper.cpp WASM binary
└── models/                # Optional local hosting (or fetch from Hugging Face CORS URL)
    └── ggml-base-q5_1.bin
```

---

## 3. Step-by-Step Implementation Plan

### Phase 1: Build or Obtain WASM Artifacts
1. Obtain prebuilt `whisper.wasm` artifacts or compile from `ggerganov/whisper.cpp` using Emscripten (`emcmake cmake` + `make libmain`).
2. Select target model file:
   - Multilingual: `ggml-base-q5_1.bin` (~57 MB, best size/accuracy balance).
   - English-only: `ggml-base.en-q5_1.bin` (~57 MB, faster and more accurate for English).
3. Host the `.bin` file on the same static origin (or fetch directly from Hugging Face `ggerganov/whisper.cpp` repo).

### Phase 2: Cross-Origin Isolation (Required for Multi-Threading)
`SharedArrayBuffer` requires `window.crossOriginIsolated === true`.
1. **Option A (Server Headers — Preferred):** Configure static host (Cloudflare Pages `_headers`, Netlify `_headers`, Nginx) with:
   ```text
   Cross-Origin-Opener-Policy: same-origin
   Cross-Origin-Embedder-Policy: require-corp
   ```
2. **Option B (No Header Control):** Include `coi-serviceworker.js` in `<head>` of `index.html` to intercept requests and inject headers client-side (reloads once on first visit).
3. **Fallback:** If `crossOriginIsolated` is `false`, compile/load a single-threaded WASM build (slower, no `SharedArrayBuffer` needed).

### Phase 3: Static UI (`index.html`)
1. Build a minimal vanilla HTML interface with:
   - **Cross-origin status indicator** (`crossOriginIsolated` check).
   - **Model manager:** Download button, progress bar, "Cached in IndexedDB" indicator, and "Clear Cache" button.
   - **Controls:** `Start Recording`, `Stop & Transcribe`, language selector, thread count slider (`1` to `Math.min(navigator.hardwareConcurrency, 8)`).
   - **Output:** Transcript display + timestamps toggle + copy button.

### Phase 4: Model Download & IndexedDB Caching
1. Create a small IndexedDB wrapper (`whisper-models-db`, object store `models`).
2. On model load:
   - Check IndexedDB for `ggml-base-q5_1.bin`.
   - If missing, `fetch()` with `ReadableStream` reader to report byte download progress, assemble `Uint8Array`, and save to IndexedDB.
3. Mount the model into Emscripten's in-memory virtual filesystem:
   ```js
   Module.FS_unlink('whisper.bin'); // if already mounted
   Module.FS_createDataFile('/', 'whisper.bin', modelUint8Array, true, true);
   ```
4. Initialize Whisper context:
   ```js
   const instance = Module.init('whisper.bin');
   ```

### Phase 5: Audio Capture & 16 kHz Mono PCM Resampling
`whisper.cpp` requires 16 kHz mono `Float32Array` samples.
1. Capture microphone input via `navigator.mediaDevices.getUserMedia({ audio: true })`.
2. Record via `MediaRecorder` (for record-then-transcribe) or `AudioWorkletNode` (for direct PCM buffering / pseudo-streaming).
3. Resample captured audio to 16,000 Hz mono using `OfflineAudioContext` or `new AudioContext({ sampleRate: 16000 })` + `decodeAudioData`.
4. Extract mono `Float32Array` (`pcmf32`).

### Phase 6: WASM Inference & Output Capture
1. Configure Emscripten `Module` callbacks before loading `libmain.js`:
   - `print: (text) => handleSegment(text)` — receives transcribed text/timestamps emitted by `whisper.cpp`.
   - `printErr: (text) => console.debug(text)` — logs/status.
2. Run transcription:
   ```js
   Module.full_default(instance, pcmf32, language, numThreads, translateFlag);
   ```
3. Parse emitted lines from `print` and append clean text to the UI transcript box.
4. *(Optional pseudo-streaming):* Every 3–5 seconds during recording, slice the latest audio window (e.g., last 10s via `AudioWorkletNode` ring buffer) and pass it to `full_default` to update interim text.

### Phase 7: Resource Cleanup & Error Handling
- Free context via `Module.free(instance)` when switching models.
- Stop all microphone tracks on stop.
- Guard against WebAssembly OOM errors on mobile devices by capping thread count (e.g., max 4 threads on mobile) and audio chunk duration (e.g., slice recordings > 2 minutes).

---

## 4. Hosting & Verification Checklist
- [ ] Serve locally with `COOP`/`COEP` headers enabled and verify `window.crossOriginIsolated === true` in DevTools Console.
- [ ] Verify model downloads once, saves to IndexedDB, and reloads offline without network requests.
- [ ] Verify `libmain.wasm` initializes without CORS or `SharedArrayBuffer` errors.
- [ ] Benchmark transcription speed across 2, 4, and 8 threads on target hardware.
- [ ] Test on both desktop and mobile browsers (checking RAM consumption).
