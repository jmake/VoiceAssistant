import { WHISPER_CONFIG } from '../src/config.js';

const STATE_LABELS = Object.freeze({
  idle: 'Idle',
  loading: 'Loading model...',
  ready: 'Ready',
  live: 'Live',
  stopping: 'Finalizing...',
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

export function createLiveUIController(root, handlers = {}) {
  if (!root) throw new Error('Live UI root element is required.');

  const q = (role) => {
    const el = root.querySelector(`[data-role="${role}"]`);
    if (!el) throw new Error(`Missing Live UI element [data-role="${role}"]`);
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
    liveBtn: q('live-btn'),
    meterBar: q('meter-bar'),
    meterLabel: q('meter-label'),
    language: q('language'),
    task: q('task'),
    meta: q('meta'),
    copyBtn: q('copy-btn'),
    clearBtn: q('clear-btn'),
    placeholder: q('placeholder'),
    committed: q('committed'),
    interim: q('interim'),
  };

  let currentState = 'idle';
  let modelReady = false;
  let lastCommitted = '';
  let lastInterim = '';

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

  function setLevel(rms) {
    const pct = Math.max(0, Math.min(100, Math.round((Number(rms) || 0) * 400)));
    els.meterBar.style.width = `${pct}%`;
    els.meterLabel.textContent = `${pct}%`;
  }

  function setState(state) {
    if (!Object.hasOwn(STATE_LABELS, state)) {
      throw new Error(`Invalid Live UI state: ${state}`);
    }
    currentState = state;
    root.dataset.state = state;
    els.status.textContent = STATE_LABELS[state];

    const busy = state === 'loading' || state === 'stopping';
    const isLive = state === 'live';

    els.progressWrap.hidden = state !== 'loading';
    els.loadBtn.disabled = busy || isLive || modelReady;
    els.loadBtn.textContent = modelReady ? 'Model Ready' : 'Load Model';
    els.liveBtn.disabled = busy;
    els.liveBtn.textContent = isLive ? 'Stop Live' : 'Start Live';
    els.language.disabled = busy;
    els.task.disabled = busy;
    if (!isLive) setLevel(0);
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
    els.loadBtn.disabled = modelReady || currentState === 'loading' || currentState === 'stopping' || currentState === 'live';
    els.loadBtn.textContent = modelReady ? 'Model Ready' : 'Load Model';
  }

  function getTranscript() {
    return [lastCommitted, lastInterim].filter(Boolean).join(' ').trim();
  }

  function setTranscript({ committed = '', interim = '', elapsedMs = null } = {}) {
    lastCommitted = (committed || '').trim();
    lastInterim = (interim || '').trim();

    els.committed.textContent = lastCommitted;
    els.interim.textContent = lastCommitted && lastInterim ? ` ${lastInterim}` : lastInterim;

    const hasText = Boolean(lastCommitted || lastInterim);
    els.placeholder.hidden = hasText;
    els.copyBtn.disabled = !hasText;
    els.clearBtn.disabled = !hasText;

    if (elapsedMs !== null && Number.isFinite(elapsedMs)) {
      els.meta.textContent = `Last update: ${(elapsedMs / 1000).toFixed(2)}s`;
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
  els.liveBtn.addEventListener('click', () => handlers.onLiveToggle?.());
  els.copyBtn.addEventListener('click', async () => {
    const text = getTranscript();
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
      els.copyBtn.textContent = 'Copied!';
      setTimeout(() => { els.copyBtn.textContent = 'Copy'; }, 1200);
    } catch {}
    handlers.onCopy?.(text);
  });
  els.clearBtn.addEventListener('click', () => {
    setTranscript({ committed: '', interim: '', elapsedMs: null });
    clearError();
    handlers.onClear?.();
  });

  setState('idle');

  return {
    setState,
    setProgress,
    setDetectedDevice,
    setDevice,
    setLevel,
    setTranscript,
    getTranscript,
    showError,
    clearError,
    getOptions,
    getState: () => currentState,
  };
}
