# Implementation Plan: Vanilla HTML Voice-to-Text with `onnx-community/whisper-base` (Transformers.js)

## 1. Architecture Overview
- **Runtime:** 100% client-side in the browser using `@huggingface/transformers` (v3+) loaded via ES module CDN.
- **Model:** `onnx-community/whisper-base` (multilingual, ~75–150 MB quantized).
- **Execution:** WebGPU (hardware-accelerated) when available, automatic fallback to WebAssembly (WASM) on CPU.
- **Caching:** Automatic via browser Cache API (works offline after first model load).
- **Backend required:** None (static file hosting or `localhost` only; HTTPS required in production for microphone access).

---

## 2. File Structure
Option A (recommended — clean separation):
```text
/
├── index.html      # UI, mic capture, audio resampling, worker messaging
└── worker.js       # Transformers.js pipeline loading & inference off main thread
```
*(Option B: Single-file `index.html` by embedding `worker.js` as a `Blob` with `{ type: 'application/javascript' }` and `new Worker(URL.createObjectURL(blob), { type: 'module' })`.)*

---

## 3. Step-by-Step Implementation Plan

### Phase 1: Static UI (`index.html`)
1. Create a minimal vanilla HTML interface with:
   - **Status & Progress bar** (model download percentage + active device: WebGPU vs. WASM).
   - **Controls:** `Load Model`, `Start Recording`, `Stop & Transcribe`, `Clear`, `Copy`.
   - **Settings:** Language dropdown (`auto`, `en`, `es`, etc.) and task selector (`transcribe` / `translate`).
   - **Output:** `<textarea>` or live transcript container.
   - **Optional:** `<input type="file" accept="audio/*">` for transcribing pre-recorded audio files.

### Phase 2: Microphone Capture & 16 kHz Audio Conversion
Whisper expects mono **16,000 Hz `Float32Array`** PCM audio.
1. Request mic permission via `navigator.mediaDevices.getUserMedia({ audio: true })`.
2. Record chunks using `MediaRecorder` (e.g., `audio/webm` or browser default).
3. On stop:
   - Combine chunks into a single `Blob` → `ArrayBuffer`.
   - Decode and resample to 16 kHz mono using `new AudioContext({ sampleRate: 16000 })` + `audioCtx.decodeAudioData(arrayBuffer)`.
   - Extract channel 0 (`audioBuffer.getChannelData(0)`) as a `Float32Array`.
   - *(If stereo, average channels down to mono before returning.)*
4. Stop all `MediaStreamTrack`s on stop to release the microphone.

### Phase 3: Web Worker & Transformers.js Pipeline (`worker.js`)
Run inference in a Module Web Worker so the browser UI never freezes.
1. Import from CDN:
   ```js
   import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
   ```
2. Detect WebGPU availability (`!!navigator.gpu`):
   - **WebGPU config:**
     - `device: 'webgpu'`
     - `dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }` (prevents fp16 WebGPU precision issues on some GPUs while keeping decoder compact).
   - **WASM fallback config:**
     - `device: 'wasm'`
     - `dtype: 'q8'`
3. Initialize singleton pipeline:
   ```js
   pipeline('automatic-speech-recognition', 'onnx-community/whisper-base', {
     device,
     dtype,
     progress_callback: (progress) => self.postMessage({ type: 'progress', data: progress }),
   });
   ```
4. Handle worker messages:
   - `load`: preload model and report ready state.
   - `transcribe`: receive transferable `Float32Array` audio buffer + language/task options.

### Phase 4: Inference & Long-Audio Chunking
1. Run transcription inside the worker:
   ```js
   const result = await transcriber(audioFloat32, {
     language: language === 'auto' ? undefined : language,
     task: 'transcribe',
     chunk_length_s: 30,
     stride_length_s: 5,
     return_timestamps: false,
   });
   ```
2. Post `{ type: 'result', text: result.text }` back to the main thread.
3. Optional streaming tokens: attach a `TextStreamer` callback to emit partial tokens to the UI as they are generated.

### Phase 5: Error Handling & Edge Cases
- **Permissions denied:** Show clear UI message if `getUserMedia` throws `NotAllowedError`.
- **Insecure context:** Warn if opened via `file://` or non-HTTPS remote URL (mic + ES module workers require `http://localhost` or `https://`).
- **WebGPU failure:** Catch initialization errors on WebGPU and automatically retry with `device: 'wasm'`.
- **Memory safety:** Transfer `audioFloat32.buffer` (`postMessage(msg, [audioFloat32.buffer])`) to avoid copying large audio arrays.

---

## 4. Hosting & Verification Checklist
- [ ] Serve locally via any static server (e.g., `python3 -m http.server 8000`) — no custom HTTP headers needed.
- [ ] Verify first load downloads ONNX files and progress bar reaches 100%.
- [ ] Reload page with DevTools Network set to **Offline** and confirm model loads from Cache API.
- [ ] Test short (<10s) and long (>45s) recordings in Chrome (WebGPU) and Firefox (WASM).
- [ ] Verify microphone indicator turns off immediately when recording stops.
