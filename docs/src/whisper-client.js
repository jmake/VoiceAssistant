import { WHISPER_CONFIG } from './config.js';

function defaultWorkerFactory() {
  return new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });
}

export function createWhisperClient(deps = {}) {
  const workerFactory = deps.createWorker || defaultWorkerFactory;
  let worker = null;
  let loaded = false;
  let device = null;
  let busy = false;
  let nextId = 1;
  const pending = new Map();

  function rejectAll(error) {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }

  function handleMessage(event) {
    const msg = event.data || {};
    const entry = pending.get(msg.id);
    if (!entry) return;

    if (msg.type === 'progress') {
      entry.onProgress?.(msg.data);
      return;
    }

    pending.delete(msg.id);
    busy = false;

    if (msg.type === 'load-result') {
      loaded = true;
      device = msg.device;
      entry.resolve({ device: msg.device, modelId: msg.modelId });
    } else if (msg.type === 'transcribe-result') {
      entry.resolve({ text: msg.text, elapsedMs: msg.elapsedMs });
    } else if (msg.type === 'error') {
      entry.reject(new Error(msg.message || 'Whisper worker error.'));
    } else {
      entry.reject(new Error(`Unexpected worker response: ${msg.type}`));
    }
  }

  function handleError(event) {
    const message = event?.message || 'Whisper worker crashed.';
    busy = false;
    loaded = false;
    device = null;
    rejectAll(new Error(message));
    if (worker) {
      worker.terminate();
      worker = null;
    }
  }

  function ensureWorker() {
    if (!worker) {
      worker = workerFactory();
      worker.onmessage = handleMessage;
      worker.onerror = handleError;
    }
    return worker;
  }

  function load(onProgress, options = {}) {
    if (loaded) {
      return Promise.resolve({ device, modelId: WHISPER_CONFIG.MODEL_ID });
    }
    if (busy) return Promise.reject(new Error('Whisper client is busy.'));

    busy = true;
    const id = nextId++;
    const activeWorker = ensureWorker();

    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress });
      activeWorker.postMessage({ type: 'load', id, options });
    });
  }

  function transcribe(pcmFloat32, options = {}) {
    if (!loaded) return Promise.reject(new Error('Model not loaded. Call load() first.'));
    if (busy) return Promise.reject(new Error('Whisper client is busy.'));
    if (!(pcmFloat32 instanceof Float32Array) || pcmFloat32.length === 0) {
      return Promise.reject(new Error('Expected non-empty Float32Array audio.'));
    }

    busy = true;
    const id = nextId++;
    const activeWorker = ensureWorker();
    const payload =
      pcmFloat32.byteOffset === 0 && pcmFloat32.byteLength === pcmFloat32.buffer.byteLength
        ? pcmFloat32
        : new Float32Array(pcmFloat32);

    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      activeWorker.postMessage(
        { type: 'transcribe', id, audio: payload, options },
        [payload.buffer],
      );
    });
  }

  function dispose() {
    rejectAll(new Error('Whisper client disposed.'));
    if (worker) {
      worker.terminate();
      worker = null;
    }
    loaded = false;
    device = null;
    busy = false;
  }

  return {
    load,
    transcribe,
    dispose,
    isLoaded: () => loaded,
    isBusy: () => busy,
    getDevice: () => device,
  };
}
