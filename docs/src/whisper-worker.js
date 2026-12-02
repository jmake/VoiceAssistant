import { WHISPER_CONFIG } from './config.js';

let transcriber = null;
let activeDevice = null;

async function hasWebGPU() {
  if (!self.navigator?.gpu) return false;
  try {
    const adapter = await self.navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function initPipeline(id, preferredDevice) {
  const { pipeline, env } = await import(WHISPER_CONFIG.TRANSFORMERS_CDN);
  env.allowLocalModels = false;

  const progressCallback = (data) => {
    self.postMessage({ type: 'progress', id, data });
  };

  const tryWebGPU = preferredDevice !== 'wasm' && (await hasWebGPU());
  if (tryWebGPU) {
    try {
      transcriber = await pipeline('automatic-speech-recognition', WHISPER_CONFIG.MODEL_ID, {
        device: 'webgpu',
        dtype: WHISPER_CONFIG.DTYPE.webgpu,
        progress_callback: progressCallback,
      });
      activeDevice = 'webgpu';
      return;
    } catch (err) {
      self.postMessage({
        type: 'progress',
        id,
        data: { status: 'fallback', message: `WebGPU unavailable (${err?.message}), falling back to WASM` },
      });
    }
  }

  transcriber = await pipeline('automatic-speech-recognition', WHISPER_CONFIG.MODEL_ID, {
    device: 'wasm',
    dtype: WHISPER_CONFIG.DTYPE.wasm,
    progress_callback: progressCallback,
  });
  activeDevice = 'wasm';
}

async function handleLoad(id, options = {}) {
  if (!transcriber) {
    await initPipeline(id, options.preferredDevice);
  }
  self.postMessage({
    type: 'load-result',
    id,
    device: activeDevice,
    modelId: WHISPER_CONFIG.MODEL_ID,
  });
}

async function handleTranscribe(id, audio, options = {}) {
  if (!transcriber) {
    throw new Error('Model not loaded. Call load() first.');
  }
  if (!(audio instanceof Float32Array) || audio.length === 0) {
    throw new Error('Expected non-empty Float32Array audio.');
  }

  const task = WHISPER_CONFIG.TASKS.includes(options.task) ? options.task : 'transcribe';
  const callOptions = {
    chunk_length_s: WHISPER_CONFIG.CHUNK_LENGTH_S,
    stride_length_s: WHISPER_CONFIG.STRIDE_LENGTH_S,
    return_timestamps: Boolean(options.returnTimestamps),
    task,
  };

  if (options.language && options.language !== 'auto') {
    callOptions.language = options.language;
  }

  const started = performance.now();
  const output = await transcriber(audio, callOptions);
  const elapsedMs = Math.round(performance.now() - started);

  self.postMessage({
    type: 'transcribe-result',
    id,
    text: (output?.text || '').trim(),
    elapsedMs,
  });
}

self.addEventListener('message', async (event) => {
  const { type, id, audio, options } = event.data || {};
  try {
    if (type === 'load') {
      await handleLoad(id, options);
    } else if (type === 'transcribe') {
      await handleTranscribe(id, audio, options);
    } else {
      throw new Error(`Unknown worker message type: ${type}`);
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      message: err?.message || String(err),
    });
  }
});
