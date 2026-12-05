import { createWhisperClient } from '../src/whisper-client.js';
import { createLiveAudio } from '../src-live/live-audio.js';
import { createLiveSession } from '../src-live/live-session.js';

export function extractCommittedDelta(prevCommitted, nextCommitted) {
  const prev = String(prevCommitted || '').trim();
  const next = String(nextCommitted || '').trim();
  if (!next || next === prev) return '';
  if (!prev) return next;
  if (next.startsWith(prev)) return next.slice(prev.length).trim();
  return next;
}

export function createVoiceBridge(deps = {}) {
  const client = deps.client || createWhisperClient();
  const audioFactory = deps.audioFactory || createLiveAudio;
  const sessionFactory = deps.sessionFactory || createLiveSession;
  const now = deps.now || (() => Date.now());
  const cooldownMs = deps.cooldownMs ?? 500;
  const getOptions = deps.getOptions || (() => ({}));

  let autoSend = deps.autoSend ?? true;
  let prevCommitted = '';
  let suppressed = false;
  let cooldownUntil = 0;
  let pendingManual = [];
  let session = null;

  function isMutedWindow() {
    return suppressed || now() < cooldownUntil;
  }

  function handleUpdate(state) {
    const committed = String(state?.committed || '').trim();
    const interim = String(state?.interim || '').trim();
    deps.onTranscript?.({ committed, interim, elapsedMs: state?.elapsedMs ?? null });

    if (committed.length < prevCommitted.length) {
      prevCommitted = committed;
      return;
    }

    const delta = extractCommittedDelta(prevCommitted, committed);
    if (!delta) return;
    prevCommitted = committed;

    if (isMutedWindow()) return;
    if (autoSend) {
      deps.onUtterance?.(delta);
    } else {
      pendingManual.push(delta);
    }
  }

  const audio = audioFactory({
    bufferOptions: { rmsThreshold: 0.008, silenceMs: 1500, ...(deps.bufferOptions || {}) },
    onLevel: (rms) => deps.onLevel?.(rms),
    onCommit: (pcm) => {
      if (isMutedWindow()) return;
      session?.enqueueCommit(pcm);
    },
  });

  session = sessionFactory({
    client,
    audio,
    getOptions,
    callbacks: {
      onUpdate: handleUpdate,
      onError: (err) => deps.onError?.(err),
    },
    config: deps.sessionConfig,
  });

  function setSuppressed(speaking) {
    const next = Boolean(speaking);
    if (suppressed && !next) cooldownUntil = now() + cooldownMs;
    suppressed = next;
  }

  function setAutoSend(enabled) {
    autoSend = Boolean(enabled);
  }

  function flushManual() {
    const text = pendingManual.join(' ').trim();
    pendingManual = [];
    if (text) deps.onUtterance?.(text);
    return text;
  }

  async function load(onProgress, options) {
    return client.load(onProgress, options);
  }

  async function start() {
    prevCommitted = String(session.getTranscript()?.committed || '').trim();
    pendingManual = [];
    await session.start();
  }

  async function stop() {
    return session.stop();
  }

  function reset() {
    prevCommitted = '';
    pendingManual = [];
    session.reset();
  }

  async function dispose() {
    if (session.isRunning()) await session.stop().catch(() => {});
    client.dispose?.();
  }

  return {
    load,
    start,
    stop,
    reset,
    dispose,
    setSuppressed,
    setAutoSend,
    flushManual,
    poll: () => session.poll?.(),
    enqueueCommit: (pcm) => {
      if (!isMutedWindow()) session.enqueueCommit(pcm);
    },
    isRunning: () => session.isRunning(),
    isLoaded: () => client.isLoaded(),
    getDevice: () => client.getDevice?.() ?? null,
    getTranscript: () => session.getTranscript(),
    isSuppressed: isMutedWindow,
  };
}
