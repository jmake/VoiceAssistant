import { createVoiceBridge } from './voice-bridge.js';
import { createAgentClient } from './agent-client.js';
import { createTtsPlayer } from './tts-player.js';
import { createAgentUI } from './agent-ui.js';

function formatProgress(info) {
  if (!info || typeof info !== 'object') return { pct: 0, label: 'Loading...' };
  if (info.status === 'fallback') return { pct: 0, label: info.message || 'Falling back to WASM...' };
  const pct = typeof info.progress === 'number' ? info.progress : 0;
  const file = info.file ? `${info.file} ` : '';
  const suffix = typeof info.progress === 'number' ? `${Math.round(pct)}%` : (info.status || '');
  return { pct, label: `${file}${suffix}`.trim() || 'Loading...' };
}

async function detectBackend() {
  if (!globalThis.navigator?.gpu) return 'wasm';
  try {
    const adapter = await globalThis.navigator.gpu.requestAdapter();
    return adapter ? 'webgpu' : 'wasm';
  } catch {
    return 'wasm';
  }
}

export function createAgentApp(root, deps = {}) {
  const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
  const initialUrl = deps.baseUrl || params.get('backend') || 'http://127.0.0.1:8000';
  const apiToken = deps.apiToken ?? params.get('token') ?? '';
  const secure = deps.isSecureContext ?? globalThis.isSecureContext ?? true;

  let busy = false;
  let agentReadyLabel = 'Agent: online';
  let bridge = null;
  let client = null;

  const ui = (deps.uiFactory || createAgentUI)(root, {
    onLoad: () => handleLoad(),
    onLiveToggle: () => handleLiveToggle(),
    onSendText: (text) => sendMessage(text),
    onCancel: () => handleCancel(),
    onMuteToggle: () => {
      tts.setMuted(!tts.isMuted());
      ui.setMuted(tts.isMuted());
    },
    onClear: () => {
      handleCancel();
      bridge.reset();
      ui.clearConversation();
    },
    onBackendChange: (url) => {
      if (!url) return;
      client = makeClient(url, client.getThreadId());
      probeHealth();
    },
  });

  ui.setBackendUrl(initialUrl);

  const tts = (deps.ttsFactory || createTtsPlayer)({
    onSpeakingChange: (speaking) => bridge?.setSuppressed(speaking),
  });

  function makeClient(baseUrl, existingThreadId) {
    return (deps.clientFactory || createAgentClient)({
      baseUrl,
      apiToken,
      threadId: existingThreadId,
      policy: deps.policy || 'queue',
      fetchImpl: deps.fetchImpl,
      callbacks: {
        onTurnStart: ({ message }) => {
          ui.clearError();
          ui.setStreaming(true);
          ui.setAgentStatus('busy', 'Agent: thinking…');
          ui.appendUserMessage(message);
          ui.startAssistantMessage();
        },
        onStatus: (ev) => ui.updateActivity(ev),
        onToken: (token) => {
          ui.appendAssistantToken(token);
          tts.pushToken(token);
        },
        onDone: () => {
          tts.flush();
          ui.finishAssistantMessage();
        },
        onCancel: () => {
          tts.cancel();
          ui.finishAssistantMessage({ cancelled: true });
        },
        onError: (err) => {
          const msg = err?.message || String(err);
          ui.showError(msg);
          ui.finishAssistantMessage({ error: msg });
        },
        onTurnEnd: () => {
          ui.setStreaming(false);
          ui.setAgentStatus('ok', agentReadyLabel);
        },
      },
    });
  }

  client = makeClient(initialUrl);
  ui.setThreadId(client.getThreadId());

  bridge = (deps.bridgeFactory || createVoiceBridge)({
    getOptions: () => ui.getOptions(),
    onLevel: (rms) => ui.setLevel(rms),
    onTranscript: (t) => ui.setTranscript(t),
    onUtterance: (text) => sendMessage(text),
    onError: (err) => ui.showError(err?.message || String(err)),
  });

  async function probeHealth() {
    ui.setAgentStatus('checking', 'Agent: checking…');
    try {
      const h = await client.health();
      agentReadyLabel = `Agent: ${h.model || 'online'}`;
      ui.setAgentStatus('ok', agentReadyLabel);
    } catch {
      ui.setAgentStatus('offline', 'Agent: offline');
    }
  }

  function sendMessage(text) {
    return client.send(text).catch(() => {});
  }

  function handleCancel() {
    tts.cancel();
    client.cancel();
  }

  async function ensureModelLoaded() {
    if (bridge.isLoaded()) return;
    ui.setState('loading');
    ui.setProgress(0, 'Initializing Whisper model...');
    const res = await bridge.load((info) => {
      const { pct, label } = formatProgress(info);
      ui.setProgress(pct, label);
    });
    ui.setDevice(res.device);
    ui.setState('ready');
  }

  async function handleLoad() {
    if (busy || bridge.isRunning()) return;
    busy = true;
    ui.clearError();
    try {
      await ensureModelLoaded();
    } catch (err) {
      ui.showError(err?.message || String(err));
      ui.setState('error');
    } finally {
      busy = false;
    }
  }

  async function handleLiveToggle() {
    if (busy) return;
    busy = true;
    ui.clearError();
    try {
      if (!bridge.isRunning()) {
        if (!secure) throw new Error('Microphone requires HTTPS or http://localhost.');
        await ensureModelLoaded();
        await bridge.start();
        ui.setState('live');
      } else {
        ui.setState('stopping');
        await bridge.stop();
        ui.setState('ready');
      }
    } catch (err) {
      await bridge.stop().catch(() => {});
      ui.showError(err?.message || String(err));
      ui.setState('error');
    } finally {
      busy = false;
    }
  }

  if (!secure) {
    ui.showError('Insecure context detected. Serve over HTTPS or http://localhost for microphone access.');
  }
  Promise.resolve((deps.detectBackend || detectBackend)())
    .then((b) => { if (!bridge.isLoaded()) ui.setDetectedDevice(b); })
    .catch(() => {});
  probeHealth();

  return { ui, bridge, client, tts, probeHealth, handleLoad, handleLiveToggle, handleCancel };
}

const defaultRoot = typeof document !== 'undefined' ? document.getElementById('voice-agent-app') : null;
if (defaultRoot && !defaultRoot.dataset.manualBoot) {
  createAgentApp(defaultRoot);
}
