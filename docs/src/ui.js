import { WHISPER_CONFIG } from './config.js';

const STATE_LABELS = Object.freeze({
  idle: 'Idle',
  loading: 'Loading model...',
  ready: 'Ready',
  recording: 'Recording...',
  transcribing: 'Transcribing...',
  error: 'Error',
});

function populateSelect(select, items) {
  select.innerHTML = '';
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item.value;
    opt.textContent = item.label;
    select.appendChild(opt);
  }
}

export function createUIController(root, handlers = {}) {
  if (!root) throw new Error('UI root element is required.');

  const q = (role) => {
    const el = root.querySelector(`[data-role="${role}"]`);
    if (!el) throw new Error(`Missing UI element [data-role="${role}"]`);
    return el;
  };

  const els = {
    status: q('status'),
    device: q('device'),
    progressWrap: q('progress-wrap'),
    progressBar: q('progress-bar'),
    progressLabel: q('progress-label'),
    error: q('error'),
    loadBtn: q('load-btn'),
    recordBtn: q('record-btn'),
    uploadBtn: q('upload-btn'),
    fileInput: q('file-input'),
    language: q('language'),
    task: q('task'),
    meta: q('meta'),
    copyBtn: q('copy-btn'),
    clearBtn: q('clear-btn'),
    transcript: q('transcript'),
  };

  let currentState = 'idle';
  let modelReady = false;

  populateSelect(
    els.language,
    WHISPER_CONFIG.LANGUAGES.map((l) => ({ value: l.code, label: l.label })),
  );
  populateSelect(
    els.task,
    WHISPER_CONFIG.TASKS.map((t) => ({
      value: t,
      label: t === 'transcribe' ? 'Transcribe' : 'Translate to English',
    })),
  );

  function setState(state) {
    if (!Object.hasOwn(STATE_LABELS, state)) {
      throw new Error(`Invalid UI state: ${state}`);
    }
    currentState = state;
    root.dataset.state = state;
    els.status.textContent = STATE_LABELS[state];

    const busy = state === 'loading' || state === 'transcribing';
    const isRecording = state === 'recording';

    els.progressWrap.hidden = state !== 'loading';
    els.loadBtn.disabled = busy || isRecording || modelReady;
    els.loadBtn.textContent = modelReady ? 'Model Ready' : 'Load Model';
    els.recordBtn.disabled = busy;
    els.recordBtn.textContent = isRecording ? 'Stop Recording' : 'Start Recording';
    els.uploadBtn.disabled = busy || isRecording;
    els.language.disabled = busy || isRecording;
    els.task.disabled = busy || isRecording;
  }

  function setProgress(percent, label = '') {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    els.progressBar.style.width = `${clamped}%`;
    els.progressLabel.textContent = label || `${Math.round(clamped)}%`;
  }

  function setDetectedDevice(device) {
    if (modelReady) return;
    els.device.textContent = device ? `Backend: ${device.toUpperCase()}` : 'Backend: —';
  }

  function setDevice(device) {
    modelReady = Boolean(device);
    els.device.textContent = device ? `Backend: ${device.toUpperCase()}` : 'Backend: —';
    els.loadBtn.disabled = modelReady || currentState === 'loading' || currentState === 'transcribing' || currentState === 'recording';
    els.loadBtn.textContent = modelReady ? 'Model Ready' : 'Load Model';
  }

  function setTranscript(text, elapsedMs = null) {
    const value = text || '';
    els.transcript.value = value;
    const hasText = value.length > 0;
    els.copyBtn.disabled = !hasText;
    els.clearBtn.disabled = !hasText;
    if (elapsedMs !== null && Number.isFinite(elapsedMs)) {
      els.meta.textContent = `Transcribed in ${(elapsedMs / 1000).toFixed(2)}s`;
    } else if (!hasText) {
      els.meta.textContent = 'No transcript yet';
    }
  }

  function showError(message) {
    els.error.textContent = message || 'Unknown error.';
    els.error.hidden = false;
  }

  function clearError() {
    els.error.textContent = '';
    els.error.hidden = true;
  }

  function getOptions() {
    return { language: els.language.value, task: els.task.value };
  }

  els.loadBtn.addEventListener('click', () => handlers.onLoad?.());
  els.recordBtn.addEventListener('click', () => handlers.onRecordToggle?.());
  els.uploadBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files?.[0];
    els.fileInput.value = '';
    if (file) handlers.onFileSelect?.(file);
  });
  els.copyBtn.addEventListener('click', async () => {
    if (!els.transcript.value) return;
    try {
      await navigator.clipboard?.writeText(els.transcript.value);
      els.copyBtn.textContent = 'Copied!';
      setTimeout(() => { els.copyBtn.textContent = 'Copy'; }, 1200);
    } catch {}
    handlers.onCopy?.(els.transcript.value);
  });
  els.clearBtn.addEventListener('click', () => {
    setTranscript('');
    clearError();
    handlers.onClear?.();
  });

  setState('idle');

  return {
    setState,
    setProgress,
    setDetectedDevice,
    setDevice,
    setTranscript,
    getTranscript: () => els.transcript.value,
    showError,
    clearError,
    getOptions,
    getState: () => currentState,
  };
}
