import { WHISPER_CONFIG } from '../src/config.js';

const STATE_LABELS = Object.freeze({
  idle: 'Idle',
  loading: 'Loading model...',
  ready: 'Ready',
  live: 'Live',
  stopping: 'Finalizing...',
  error: 'Error',
});

export function createAgentUI(root, handlers = {}) {
  if (!root) throw new Error('Agent UI root element is required.');

  const q = (role) => {
    const el = root.querySelector(`[data-role="${role}"]`);
    if (!el) throw new Error(`Missing Agent UI element [data-role="${role}"]`);
    return el;
  };

  const els = {
    status: q('status'),
    device: q('device'),
    agentStatus: q('agent-status'),
    progressWrap: q('progress-wrap'),
    progressBar: q('progress-bar'),
    progressLabel: q('progress-label'),
    error: q('error'),
    loadBtn: q('load-btn'),
    liveBtn: q('live-btn'),
    cancelBtn: q('cancel-btn'),
    muteBtn: q('mute-btn'),
    clearBtn: q('clear-btn'),
    meterBar: q('meter-bar'),
    meterLabel: q('meter-label'),
    language: q('language'),
    backendUrl: q('backend-url'),
    activityPills: q('activity-pills'),
    placeholder: q('placeholder'),
    committed: q('committed'),
    interim: q('interim'),
    threadMeta: q('thread-meta'),
    chatFeed: q('chat-feed'),
    chatEmpty: q('chat-empty'),
    textForm: q('text-form'),
    textInput: q('text-input'),
  };

  let currentState = 'idle';
  let modelReady = false;
  let activeTurn = null;
  const activePills = new Map();

  for (const lang of WHISPER_CONFIG.LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = lang.label;
    els.language.appendChild(opt);
  }

  function setLevel(rms) {
    const pct = Math.max(0, Math.min(100, Math.round((Number(rms) || 0) * 400)));
    els.meterBar.style.width = `${pct}%`;
    els.meterLabel.textContent = `${pct}%`;
  }

  function setState(state) {
    if (!Object.hasOwn(STATE_LABELS, state)) throw new Error(`Invalid UI state: ${state}`);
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
    if (!isLive) setLevel(0);
  }

  function setProgress(pct, label = '') {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    els.progressBar.style.width = `${clamped}%`;
    els.progressLabel.textContent = label || `${Math.round(clamped)}%`;
  }

  function setDetectedDevice(device) {
    if (!modelReady) els.device.textContent = device ? `Backend: ${device.toUpperCase()}` : 'Backend: —';
  }

  function setDevice(device) {
    modelReady = Boolean(device);
    els.device.textContent = device ? `Backend: ${device.toUpperCase()}` : 'Backend: —';
    els.loadBtn.disabled = modelReady || currentState === 'loading' || currentState === 'live';
    els.loadBtn.textContent = modelReady ? 'Model Ready' : 'Load Model';
  }

  function setAgentStatus(status, label) {
    els.agentStatus.dataset.agent = status;
    els.agentStatus.textContent = label;
  }

  function setStreaming(streaming) {
    els.cancelBtn.disabled = !streaming;
  }

  function setMuted(muted) {
    els.muteBtn.setAttribute('aria-pressed', String(Boolean(muted)));
    els.muteBtn.textContent = muted ? 'TTS: Muted' : 'TTS: On';
  }

  function setTranscript({ committed = '', interim = '' } = {}) {
    const c = (committed || '').trim();
    const i = (interim || '').trim();
    els.committed.textContent = c;
    els.interim.textContent = c && i ? ` ${i}` : i;
    els.placeholder.hidden = Boolean(c || i);
  }

  function appendUserMessage(text) {
    els.chatEmpty.hidden = true;
    const msg = document.createElement('div');
    msg.className = 'chat-msg user';
    const role = document.createElement('div');
    role.className = 'chat-role';
    role.textContent = 'You';
    const body = document.createElement('div');
    body.className = 'chat-body';
    body.textContent = text;
    msg.append(role, body);
    els.chatFeed.appendChild(msg);
    els.chatFeed.scrollTop = els.chatFeed.scrollHeight;
  }

  function startAssistantMessage() {
    els.chatEmpty.hidden = true;
    const msg = document.createElement('div');
    msg.className = 'chat-msg assistant';
    const role = document.createElement('div');
    role.className = 'chat-role';
    role.textContent = 'Agent';
    const pills = document.createElement('div');
    pills.className = 'chat-turn-pills';
    const body = document.createElement('div');
    body.className = 'chat-body';
    msg.append(role, pills, body);
    els.chatFeed.appendChild(msg);
    els.chatFeed.scrollTop = els.chatFeed.scrollHeight;
    activeTurn = { msg, pills, body, map: new Map() };
  }

  function appendAssistantToken(token) {
    if (!activeTurn) startAssistantMessage();
    activeTurn.body.textContent += token;
    els.chatFeed.scrollTop = els.chatFeed.scrollHeight;
  }

  function updateActivity({ kind = 'tool', name = 'tool', state = 'start' } = {}) {
    const key = `${kind}:${name}`;
    const label = `${kind === 'subagent' ? 'subagent' : 'tool'}: ${name} (${state === 'end' ? 'done' : 'running'})`;
    const upsert = (container, map) => {
      let pill = map.get(key);
      if (!pill) {
        pill = document.createElement('span');
        pill.className = 'activity-pill';
        container.appendChild(pill);
        map.set(key, pill);
      }
      pill.dataset.kind = kind;
      pill.dataset.state = state;
      pill.textContent = label;
    };
    upsert(els.activityPills, activePills);
    if (activeTurn) upsert(activeTurn.pills, activeTurn.map);
  }

  function finishAssistantMessage({ cancelled = false, error = '' } = {}) {
    if (activeTurn && !activeTurn.body.textContent.trim()) {
      activeTurn.body.textContent = cancelled ? '(cancelled)' : (error ? `Error: ${error}` : '(no output)');
    }
    activeTurn = null;
  }

  function clearConversation() {
    els.activityPills.innerHTML = '';
    activePills.clear();
    activeTurn = null;
    for (const node of [...els.chatFeed.querySelectorAll('.chat-msg')]) node.remove();
    els.chatEmpty.hidden = false;
    setTranscript({ committed: '', interim: '' });
    clearError();
  }

  function showError(msg) {
    els.error.textContent = msg || 'Unknown error.';
    els.error.hidden = false;
  }

  function clearError() {
    els.error.textContent = '';
    els.error.hidden = true;
  }

  els.loadBtn.addEventListener('click', () => handlers.onLoad?.());
  els.liveBtn.addEventListener('click', () => handlers.onLiveToggle?.());
  els.cancelBtn.addEventListener('click', () => handlers.onCancel?.());
  els.muteBtn.addEventListener('click', () => handlers.onMuteToggle?.());
  els.clearBtn.addEventListener('click', () => handlers.onClear?.());
  els.backendUrl.addEventListener('change', () => handlers.onBackendChange?.(els.backendUrl.value.trim()));
  els.textForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.textInput.value.trim();
    if (!text) return;
    els.textInput.value = '';
    handlers.onSendText?.(text);
  });

  setState('idle');

  return {
    setState,
    setProgress,
    setDetectedDevice,
    setDevice,
    setLevel,
    setAgentStatus,
    setStreaming,
    setMuted,
    setTranscript,
    setThreadId: (id) => { els.threadMeta.textContent = id ? `Thread: ${id.slice(0, 18)}` : ''; },
    setBackendUrl: (url) => { els.backendUrl.value = url; },
    getBackendUrl: () => els.backendUrl.value.trim(),
    getOptions: () => ({ language: els.language.value, task: 'transcribe' }),
    appendUserMessage,
    startAssistantMessage,
    appendAssistantToken,
    updateActivity,
    finishAssistantMessage,
    clearConversation,
    showError,
    clearError,
  };
}
