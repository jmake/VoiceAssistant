import { WHISPER_CONFIG } from './config.js';

function getAudioContextClass(deps) {
  return deps.AudioContextClass || globalThis.AudioContext || globalThis.webkitAudioContext;
}

function getOfflineContextClass(deps) {
  return deps.OfflineAudioContextClass || globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
}

function releaseTracks(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return;
  for (const track of stream.getTracks()) {
    if (typeof track.stop === 'function') track.stop();
  }
}

export function mixToMono(audioBuffer) {
  const { numberOfChannels, length } = audioBuffer;
  if (numberOfChannels <= 0 || length === 0) return new Float32Array(0);
  if (numberOfChannels === 1) return new Float32Array(audioBuffer.getChannelData(0));

  const mono = new Float32Array(length);
  for (let ch = 0; ch < numberOfChannels; ch += 1) {
    const channelData = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) mono[i] += channelData[i];
  }
  const scale = 1 / numberOfChannels;
  for (let i = 0; i < length; i += 1) mono[i] *= scale;
  return mono;
}

export async function decodeAudioBuffer(
  arrayBuffer,
  targetRate = WHISPER_CONFIG.TARGET_SAMPLE_RATE,
  deps = {},
) {
  if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength === 0) {
    throw new Error('Audio buffer is empty or invalid.');
  }

  const AudioCtx = getAudioContextClass(deps);
  if (!AudioCtx) throw new Error('Web Audio API is not supported in this browser.');

  const ctx = new AudioCtx();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } catch (err) {
    throw new Error(`Failed to decode audio: ${err?.message || 'unsupported format'}`);
  } finally {
    if (typeof ctx.close === 'function') await ctx.close().catch(() => {});
  }

  if (decoded.sampleRate === targetRate) return mixToMono(decoded);

  const OfflineCtx = getOfflineContextClass(deps);
  if (!OfflineCtx) throw new Error('OfflineAudioContext is not supported in this browser.');

  const frameCount = Math.max(1, Math.round(decoded.duration * targetRate));
  const offline = new OfflineCtx(1, frameCount, targetRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);

  const rendered = await offline.startRendering();
  return new Float32Array(rendered.getChannelData(0));
}

export async function decodeAudioFile(
  file,
  targetRate = WHISPER_CONFIG.TARGET_SAMPLE_RATE,
  deps = {},
) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new Error('Expected a valid File or Blob.');
  }
  const buffer = await file.arrayBuffer();
  return decodeAudioBuffer(buffer, targetRate, deps);
}

export function createRecorder(deps = {}) {
  const targetRate = deps.targetRate || WHISPER_CONFIG.TARGET_SAMPLE_RATE;
  let stream = null;
  let recorder = null;
  let chunks = [];
  let recording = false;

  async function start() {
    if (recording) throw new Error('Recorder is already active.');

    const mediaDevices = deps.mediaDevices || globalThis.navigator?.mediaDevices;
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      throw new Error('Microphone API unavailable. Use HTTPS or localhost.');
    }

    const RecorderClass = deps.MediaRecorderClass || globalThis.MediaRecorder;
    if (!RecorderClass) throw new Error('MediaRecorder is not supported in this browser.');

    stream = await mediaDevices.getUserMedia({ audio: true });
    chunks = [];

    try {
      recorder = new RecorderClass(stream);
    } catch (err) {
      releaseTracks(stream);
      stream = null;
      throw err;
    }

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };

    recording = true;
    recorder.start();
  }

  function stop() {
    if (!recording || !recorder) {
      return Promise.reject(new Error('Recorder is not active.'));
    }

    const activeRecorder = recorder;
    const activeStream = stream;
    const mimeType = activeRecorder.mimeType || 'audio/webm';

    return new Promise((resolve, reject) => {
      activeRecorder.onerror = (event) => {
        cleanup();
        reject(new Error(event?.error?.message || 'Recording failed.'));
      };
      activeRecorder.onstop = async () => {
        const blob = new Blob(chunks, { type: mimeType });
        cleanup();
        try {
          const pcm = await decodeAudioFile(blob, targetRate, deps);
          resolve({ pcm, sampleRate: targetRate, durationSec: pcm.length / targetRate });
        } catch (err) {
          reject(err);
        }
      };
      activeRecorder.stop();
    });

    function cleanup() {
      releaseTracks(activeStream);
      stream = null;
      recorder = null;
      chunks = [];
      recording = false;
    }
  }

  function cancel() {
    if (recorder && recording) {
      recorder.onstop = null;
      recorder.onerror = null;
      try { recorder.stop(); } catch {}
    }
    releaseTracks(stream);
    stream = null;
    recorder = null;
    chunks = [];
    recording = false;
  }

  return { start, stop, cancel, isRecording: () => recording };
}
