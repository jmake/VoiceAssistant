import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SAMPLE_RATE = 16000;
const PHRASE = 'hello world testing live speech recognition';

function encodeMonoWav(samples, sampleRate = SAMPLE_RATE) {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buf;
}

function parsePcm16Wav(buf) {
  let offset = 12;
  let sampleRate = SAMPLE_RATE;
  let channels = 1;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
    } else if (id === 'data') {
      dataStart = offset + 8;
      dataSize = Math.min(size, buf.length - dataStart);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataStart < 0) throw new Error('Invalid WAV: missing data chunk');

  const frameCount = Math.floor(dataSize / (2 * channels));
  const mono = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch += 1) {
      sum += buf.readInt16LE(dataStart + (i * channels + ch) * 2) / 32768;
    }
    mono[i] = sum / channels;
  }
  return { samples: mono, sampleRate };
}

function resampleLinear(samples, fromRate, toRate = SAMPLE_RATE) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.max(1, Math.floor(samples.length / ratio)));
  for (let i = 0; i < out.length; i += 1) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, samples.length - 1);
    out[i] = samples[lo] + (samples[hi] - samples[lo]) * (pos - lo);
  }
  return out;
}

function padAndNormalize(samples, preSec = 0.4, postSec = 1.8) {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) peak = Math.max(peak, Math.abs(samples[i]));
  const gain = peak > 0 ? 0.7 / peak : 1;

  const pre = Math.round(preSec * SAMPLE_RATE);
  const post = Math.round(postSec * SAMPLE_RATE);
  const out = new Float32Array(pre + samples.length + post);
  for (let i = 0; i < samples.length; i += 1) out[pre + i] = samples[i] * gain;
  return out;
}

function synthesizeFallbackTone(durationSec = 1.5) {
  const len = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t);
    out[i] = env * (0.4 * Math.sin(2 * Math.PI * 330 * t) + 0.3 * Math.sin(2 * Math.PI * 660 * t));
  }
  return padAndNormalize(out, 0.4, 1.8);
}

function trySynthesizeTts(rawPath) {
  const candidates = [
    ['espeak-ng', ['-s', '135', '-v', 'en-us', '-w', rawPath, PHRASE]],
    ['espeak', ['-s', '135', '-v', 'en-us', '-w', rawPath, PHRASE]],
    ['say', ['-o', rawPath, '--data-format=LEI16@16000', PHRASE]],
  ];
  for (const [cmd, args] of candidates) {
    try {
      execFileSync(cmd, args, { stdio: 'ignore' });
      return cmd;
    } catch {}
  }
  return null;
}

export async function ensureSpeechFixture(cacheDir) {
  await fs.mkdir(cacheDir, { recursive: true });
  const rawPath = path.join(cacheDir, 'raw-tts.wav');
  const outPath = path.join(cacheDir, 'speech-hello.wav');

  const engine = trySynthesizeTts(rawPath);
  if (engine) {
    const { samples, sampleRate } = parsePcm16Wav(await fs.readFile(rawPath));
    const padded = padAndNormalize(resampleLinear(samples, sampleRate, SAMPLE_RATE));
    await fs.writeFile(outPath, encodeMonoWav(padded));
    await fs.unlink(rawPath).catch(() => {});
    return { wavPath: outPath, hasSpeech: true, engine };
  }

  await fs.writeFile(outPath, encodeMonoWav(synthesizeFallbackTone()));
  return { wavPath: outPath, hasSpeech: false, engine: 'fallback-tone' };
}
