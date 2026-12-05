class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunkSize = 2048;
    this.buffer = new Float32Array(this.chunkSize);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;

    for (let i = 0; i < ch0.length; i += 1) {
      this.buffer[this.offset] = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      this.offset += 1;

      if (this.offset >= this.chunkSize) {
        const out = this.buffer;
        this.port.postMessage({ samples: out }, [out.buffer]);
        this.buffer = new Float32Array(this.chunkSize);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
