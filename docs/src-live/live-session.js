import { WHISPER_CONFIG } from '../src/config.js';

export function createLiveSession({
  client,
  audio,
  getOptions = () => ({}),
  callbacks = {},
  config = {},
}) {
  if (!client) throw new Error('Whisper client is required.');
  if (!audio) throw new Error('Live audio source is required.');

  const sampleRate = config.sampleRate || WHISPER_CONFIG.TARGET_SAMPLE_RATE;
  const pollIntervalMs = config.pollIntervalMs ?? 700;
  const minSpeechSamples = Math.round((config.minSpeechSec ?? 0.4) * sampleRate);
  const minGrowthSamples = Math.round((config.minGrowthSec ?? 0.4) * sampleRate);
  const minCommitSamples = Math.round(WHISPER_CONFIG.MIN_AUDIO_SECONDS * sampleRate);

  let running = false;
  let timerId = null;
  let committed = [];
  let interim = '';
  let lastElapsedMs = null;
  let lastSnapshotLen = 0;
  let commitQueue = [];
  let inFlight = null;

  function snapshotState() {
    return {
      committed: committed.join(' ').trim(),
      interim,
      elapsedMs: lastElapsedMs,
    };
  }

  function emitUpdate() {
    callbacks.onUpdate?.(snapshotState());
  }

  async function runPass(pcm, isCommit) {
    try {
      const { text, elapsedMs } = await client.transcribe(pcm, getOptions());
      const cleaned = (text || '').trim();
      lastElapsedMs = elapsedMs;

      if (isCommit) {
        if (cleaned) committed.push(cleaned);
        interim = '';
        lastSnapshotLen = 0;
        emitUpdate();
      } else if (running && commitQueue.length === 0) {
        interim = cleaned;
        emitUpdate();
      }
    } catch (err) {
      callbacks.onError?.(err);
    }
  }

  function processNext() {
    if (inFlight || client.isBusy()) return inFlight;

    if (commitQueue.length > 0) {
      const pcm = commitQueue.shift();
      inFlight = runPass(pcm, true).finally(() => {
        inFlight = null;
        if (commitQueue.length > 0) processNext();
      });
      return inFlight;
    }

    if (!running) return null;
    const snap = audio.getSnapshot();
    if (!snap || snap.length < minSpeechSamples) return null;
    if (snap.length - lastSnapshotLen < minGrowthSamples) return null;

    lastSnapshotLen = snap.length;
    inFlight = runPass(snap, false).finally(() => {
      inFlight = null;
      if (commitQueue.length > 0) processNext();
    });
    return inFlight;
  }

  function enqueueCommit(pcm) {
    if (!pcm || pcm.length < minCommitSamples) return;
    commitQueue.push(new Float32Array(pcm));
    lastSnapshotLen = 0;
    processNext();
  }

  async function start() {
    if (running) throw new Error('Live session is already running.');
    if (!client.isLoaded()) throw new Error('Model not loaded. Call client.load() first.');

    commitQueue = [];
    lastSnapshotLen = 0;
    interim = '';
    await audio.start();
    running = true;
    timerId = setInterval(() => { processNext(); }, pollIntervalMs);
  }

  async function stop() {
    if (!running) return snapshotState();
    running = false;
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }

    await audio.stop();

    while (inFlight || commitQueue.length > 0) {
      const task = inFlight || processNext();
      if (!task) break;
      await task;
    }

    if (interim) {
      interim = '';
      emitUpdate();
    }
    return snapshotState();
  }

  function reset() {
    committed = [];
    interim = '';
    lastElapsedMs = null;
    lastSnapshotLen = 0;
    emitUpdate();
  }

  return {
    start,
    stop,
    reset,
    enqueueCommit,
    poll: processNext,
    isRunning: () => running,
    getTranscript: snapshotState,
  };
}
