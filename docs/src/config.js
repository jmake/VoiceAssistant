export const WHISPER_CONFIG = Object.freeze({
  MODEL_ID: 'onnx-community/whisper-base',
  TRANSFORMERS_CDN: 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3',
  TARGET_SAMPLE_RATE: 16000,
  CHUNK_LENGTH_S: 30,
  STRIDE_LENGTH_S: 5,
  MIN_AUDIO_SECONDS: 0.2,
  DTYPE: Object.freeze({
    webgpu: Object.freeze({
      encoder_model: 'fp32',
      decoder_model_merged: 'q4',
    }),
    wasm: 'q8',
  }),
  TASKS: Object.freeze(['transcribe', 'translate']),
  LANGUAGES: Object.freeze([
    Object.freeze({ code: 'auto', label: 'Auto-detect' }),
    Object.freeze({ code: 'en', label: 'English' }),
    Object.freeze({ code: 'es', label: 'Spanish' }),
    Object.freeze({ code: 'fr', label: 'French' }),
    Object.freeze({ code: 'de', label: 'German' }),
    Object.freeze({ code: 'pt', label: 'Portuguese' }),
    Object.freeze({ code: 'it', label: 'Italian' }),
    Object.freeze({ code: 'ja', label: 'Japanese' }),
    Object.freeze({ code: 'zh', label: 'Chinese' }),
  ]),
});
