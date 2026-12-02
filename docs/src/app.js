import { WHISPER_CONFIG } from './config.js';
import { createRecorder, decodeAudioFile } from './audio-capture.js';
import { createWhisperClient } from './whisper-client.js';
import { createUIController } from './ui.js';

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

export function createApp(root, deps = {}) {
  const recorder = deps.recorder || createRecorder();
  const client = deps.client || createWhisperClient();
  const decodeFile = deps.decodeFile || decodeAudioFile;
  const uiFactory = deps.uiFactory || createUIController;
  const detectBackend = deps.detectBackend || detectAvailableBackend;
  const secure = deps.isSecureContext ?? globalThis.isSecureContext ?? true;

  let busy = false;

  const ui = uiFactory(root, {
    onLoad: () => handleLoad(),
    onRecordToggle: () => handleRecordToggle(),
    onFileSelect: (file) => handleFileSelect(file),
  });

  function fail(err) {
    ui.showError(err?.message || String(err));
    ui.setState('error');
  }

  function handleProgress(info) {
    const { pct, label } = formatProgress(info);
    ui.setProgress(pct, label);
  }

  async function ensureModelLoaded() {
    if (client.isLoaded()) return;
    ui.setState('loading');
    ui.setProgress(0, 'Initializing model...');
    const result = await client.load(handleProgress);
    ui.setDevice(result.device);
    ui.setState('ready');
  }

  async function runTranscription(pcm) {
    const durationSec = pcm.length / WHISPER_CONFIG.TARGET_SAMPLE_RATE;
    if (durationSec < WHISPER_CONFIG.MIN_AUDIO_SECONDS) {
      throw new Error(`Audio is too short (${durationSec.toFixed(2)}s). Minimum is ${WHISPER_CONFIG.MIN_AUDIO_SECONDS}s.`);
    }
    ui.setState('transcribing');
    const { text, elapsedMs } = await client.transcribe(pcm, ui.getOptions());
    ui.setTranscript(text || '(No speech detected)', elapsedMs);
    ui.setState('ready');
  }

  async function handleLoad() {
    if (busy || recorder.isRecording()) return;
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

  async function handleRecordToggle() {
    if (busy) return;
    busy = true;
    ui.clearError();
    try {
      if (!recorder.isRecording()) {
        if (!secure) {
          throw new Error('Microphone requires HTTPS or http://localhost.');
        }
        await ensureModelLoaded();
        await recorder.start();
        ui.setState('recording');
      } else {
        const { pcm } = await recorder.stop();
        await runTranscription(pcm);
      }
    } catch (err) {
      recorder.cancel?.();
      fail(err);
    } finally {
      busy = false;
    }
  }

  async function handleFileSelect(file) {
    if (!file || busy || recorder.isRecording()) return;
    busy = true;
    ui.clearError();
    try {
      await ensureModelLoaded();
      ui.setState('transcribing');
      const pcm = await decodeFile(file);
      await runTranscription(pcm);
    } catch (err) {
      fail(err);
    } finally {
      busy = false;
    }
  }

  function dispose() {
    recorder.cancel?.();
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
    handleLoad,
    handleRecordToggle,
    handleFileSelect,
    dispose,
    isBusy: () => busy,
  };
}

const defaultRoot = typeof document !== 'undefined' ? document.getElementById('stt-app') : null;
if (defaultRoot && !defaultRoot.dataset.manualBoot) {
  createApp(defaultRoot);
}
