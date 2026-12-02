import { WHISPER_CONFIG } from '../src/config.js';

function concatChunks(chunks, totalLength) {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function releaseTracks(stream) {
  if (!stream?.getTracks) return;
  for (const track of stream.getTracks()) track.stop?.();
}

export function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) sumSq += samples[i] * samples[i];
  return Math.sqrt(sumSq / samples.length);
}

export function downsampleLinear(samples, inputRate, targetRate = WHISPER_CONFIG.TARGET_SAMPLE_RATE) {
  if (!samples || samples.length === 0) return new Float32Array(0);
  if (inputRate === targetRate) return new Float32Array(samples);

  const ratio = inputRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, samples.length - 1);
    out[i] = samples[lo] + (samples[hi] - samples[lo]) * (pos - lo);
  }
  return out;
}

export function createUtteranceBuffer(options = {}) {
  const sampleRate = options.sampleRate || WHISPER_CONFIG.TARGET_SAMPLE_RATE;
  const rmsThreshold = options.rmsThreshold ?? 0.012;
  const silenceMs = options.silenceMs ?? 800;
  const minSpeechMs = options.minSpeechMs ?? 300;
  const maxWindowSamples = Math.round((options.maxWindowSec ?? 12) * sampleRate);
  const preRollLimit = Math.round(((options.preRollMs ?? 200) / 1000) * sampleRate);

  let preRoll = [];
  let preRollLen = 0;
  let active = [];
  let activeLen = 0;
  let inSpeech = false;
  let speechMs = 0;
  let silenceAccumMs = 0;

  function clearActive() {
    active = [];
    activeLen = 0;
    inSpeech = false;
    speechMs = 0;
    silenceAccumMs = 0;
  }

  function reset() {
    preRoll = [];
    preRollLen = 0;
    clearActive();
  }

  function commitInternal() {
    const emit = inSpeech && speechMs >= minSpeechMs && activeLen > 0;
    const pcm = emit ? concatChunks(active, activeLen) : new Float32Array(0);
    clearActive();
    if (emit) options.onCommit?.(pcm);
    return pcm;
  }

  function push(chunk) {
    if (!chunk || chunk.length === 0) return { rms: 0, inSpeech, activeLength: activeLen };
    const rms = computeRms(chunk);
    const chunkMs = (chunk.length / sampleRate) * 1000;

    if (!inSpeech) {
      if (rms >= rmsThreshold) {
        inSpeech = true;
        active = [...preRoll, chunk];
        activeLen = preRollLen + chunk.length;
        preRoll = [];
        preRollLen = 0;
        speechMs = chunkMs;
        silenceAccumMs = 0;
      } else {
        preRoll.push(chunk);
        preRollLen += chunk.length;
        while (preRollLen > preRollLimit && preRoll.length > 1) {
          preRollLen -= preRoll.shift().length;
        }
      }
    } else {
      active.push(chunk);
      activeLen += chunk.length;
      if (rms >= rmsThreshold) {
        speechMs += chunkMs;
        silenceAccumMs = 0;
      } else {
        silenceAccumMs += chunkMs;
      }
      if (activeLen >= maxWindowSamples || silenceAccumMs >= silenceMs) commitInternal();
    }
    return { rms, inSpeech, activeLength: activeLen };
  }

  function getSnapshot() {
    if (!inSpeech || speechMs < minSpeechMs || activeLen === 0) return new Float32Array(0);
    return concatChunks(active, activeLen);
  }

  return { push, getSnapshot, flush: commitInternal, reset };
}

export function createLiveAudio(deps = {}) {
  const targetRate = deps.targetRate || WHISPER_CONFIG.TARGET_SAMPLE_RATE;
  const workletUrl = deps.workletUrl || new URL('./pcm-worklet.js', import.meta.url);
  const buffer = createUtteranceBuffer({
    sampleRate: targetRate,
    ...(deps.bufferOptions || {}),
    onCommit: (pcm) => deps.onCommit?.(pcm),
  });

  let state = { stream: null, ctx: null, src: null, node: null, gain: null, active: false };

  async function cleanup() {
    state.active = false;
    if (state.node?.port) state.node.port.onmessage = null;
    state.node?.disconnect?.();
    state.src?.disconnect?.();
    state.gain?.disconnect?.();
    releaseTracks(state.stream);
    if (state.ctx?.close) await state.ctx.close().catch(() => {});
    state = { stream: null, ctx: null, src: null, node: null, gain: null, active: false };
  }

  async function start() {
    if (state.active) throw new Error('Live audio is already active.');
    const mediaDevices = deps.mediaDevices || globalThis.navigator?.mediaDevices;
    if (!mediaDevices?.getUserMedia) throw new Error('Microphone API unavailable. Use HTTPS or localhost.');

    const AudioCtx = deps.AudioContextClass || globalThis.AudioContext || globalThis.webkitAudioContext;
    const WorkletNode = deps.AudioWorkletNodeClass || globalThis.AudioWorkletNode;
    if (!AudioCtx || !WorkletNode) throw new Error('AudioWorklet is not supported in this browser.');

    state.stream = await mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });

    try {
      const ctx = new AudioCtx();
      state.ctx = ctx;
      if (ctx.state === 'suspended') await ctx.resume?.();
      await ctx.audioWorklet.addModule(workletUrl);

      state.src = ctx.createMediaStreamSource(state.stream);
      state.node = new WorkletNode(ctx, 'pcm-capture-processor');
      state.gain = ctx.createGain();
      state.gain.gain.value = 0;

      buffer.reset();
      state.node.port.onmessage = (event) => {
        if (!state.active || !event.data?.samples?.length) return;
        const pcm16 = downsampleLinear(event.data.samples, ctx.sampleRate, targetRate);
        const { rms } = buffer.push(pcm16);
        deps.onLevel?.(rms);
      };

      state.src.connect(state.node);
      state.node.connect(state.gain);
      state.gain.connect(ctx.destination);
      state.active = true;
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  async function stop() {
    await cleanup();
    return buffer.flush();
  }

  return { start, stop, getSnapshot: () => buffer.getSnapshot(), isActive: () => state.active };
}
