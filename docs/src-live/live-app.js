import { createWhisperClient } from '../src/whisper-client.js';
import { createLiveAudio } from './live-audio.js';
import { createLiveSession } from './live-session.js';
import { createLiveUIController } from './live-ui.js';

function formatProgress(info) {
  if (!info || typeof info !== 'object') return { pct: 0, label: 'Loading...' };
  if (info.status === 'fallback') return { pct: 0, label: info.message || 'Falling back to WASM...' };
  const pct = typeof info.progress === 'number' ? info.progress : 0;
  const file = info.file ? `${info.file} ` : '';
  const suffix = typeof info.progress === 'number' ? `${Math.round(pct)}%` : (info.status || '');
  return { pct, label: `${file}${suffix}`.trim() || 'Loading...' };
}

async function detectAvailableBackend() {
  if (!globalThis.navigator?.gpu) return 'wasm';
  try {
    const adapter = await globalThis.navigator.gpu.requestAdapter();
    return adapter ? 'webgpu' : 'wasm';
  } catch {
    return 'wasm';
  }
}

export function createLiveApp(root, deps = {}) {
  const client = deps.client || createWhisperClient();
  const uiFactory = deps.uiFactory || createLiveUIController;
  const audioFactory = deps.audioFactory || createLiveAudio;
  const sessionFactory = deps.sessionFactory || createLiveSession;
  const detectBackend = deps.detectBackend || detectAvailableBackend;
  const secure = deps.isSecureContext ?? globalThis.isSecureContext ?? true;

  let busy = false;
  let session = null;

  const ui = uiFactory(root, {
    onLoad: () => handleLoad(),
    onLiveToggle: () => handleLiveToggle(),
    onClear: () => session?.reset(),
  });

  const audio = audioFactory({
    bufferOptions: { rmsThreshold: 0.008, ...(deps.bufferOptions || {}) },
    onLevel: (rms) => ui.setLevel(rms),
    onCommit: (pcm) => session?.enqueueCommit(pcm),
  });

  session = sessionFactory({
    client,
    audio,
    getOptions: () => ui.getOptions(),
    callbacks: {
      onUpdate: (data) => ui.setTranscript(data),
      onError: (err) => ui.showError(err?.message || String(err)),
    },
    config: deps.sessionConfig,
  });

  function fail(err) {
    ui.showError(err?.message || String(err));
    ui.setState('error');
  }

  async function ensureModelLoaded() {
    if (client.isLoaded()) return;
    ui.setState('loading');
    ui.setProgress(0, 'Initializing model...');
    const result = await client.load((info) => {
      const { pct, label } = formatProgress(info);
      ui.setProgress(pct, label);
    });
    ui.setDevice(result.device);
    ui.setState('ready');
  }

  async function handleLoad() {
    if (busy || session.isRunning()) return;
    busy = true;
    ui.clearError();
    try {
      await ensureModelLoaded();
    } catch (err) {
      fail(err);
    } finally {
      busy = false;
    }
  }

  async function handleLiveToggle() {
    if (busy) return;
    busy = true;
    ui.clearError();
    try {
      if (!session.isRunning()) {
        if (!secure) throw new Error('Microphone requires HTTPS or http://localhost.');
        await ensureModelLoaded();
        await session.start();
        ui.setState('live');
      } else {
        ui.setState('stopping');
        await session.stop();
        ui.setState('ready');
      }
    } catch (err) {
      await session.stop().catch(() => {});
      fail(err);
    } finally {
      busy = false;
    }
  }

  async function dispose() {
    if (session.isRunning()) await session.stop().catch(() => {});
    client.dispose?.();
  }

  if (!secure) {
    ui.showError('Insecure context detected. Serve over HTTPS or http://localhost for microphone access.');
  }

  Promise.resolve(detectBackend())
    .then((backend) => {
      if (!client.isLoaded()) ui.setDetectedDevice?.(backend);
    })
    .catch(() => {});

  return {
    ui,
    session,
    handleLoad,
    handleLiveToggle,
    dispose,
    isBusy: () => busy,
  };
}

const defaultRoot = typeof document !== 'undefined' ? document.getElementById('live-stt-app') : null;
if (defaultRoot && !defaultRoot.dataset.manualBoot) {
  createLiveApp(defaultRoot);
}
