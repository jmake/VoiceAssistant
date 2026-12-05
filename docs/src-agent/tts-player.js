export function sanitizeSpeechText(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_#>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitCompleteSentences(buffer) {
  const sentences = [];
  const pattern = /[^.!?\n]+(?:[.!?]+|\n+)/g;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(buffer)) !== null) {
    const end = match.index + match[0].length;
    const nextChar = buffer[end];
    if (nextChar === undefined && /[.!?]$/.test(match[0])) break;
    sentences.push(match[0]);
    lastIndex = end;
  }
  return { sentences, rest: buffer.slice(lastIndex) };
}

export function createTtsPlayer(options = {}) {
  const synth = options.synth !== undefined ? options.synth : globalThis.speechSynthesis;
  const UtteranceClass =
    options.UtteranceClass !== undefined
      ? options.UtteranceClass
      : globalThis.SpeechSynthesisUtterance;
  const lang = options.lang || 'en-US';
  const rate = options.rate ?? 1.0;
  const pitch = options.pitch ?? 1.0;
  const onSpeakingChange = options.onSpeakingChange;

  let muted = Boolean(options.muted);
  let speaking = false;
  let buffer = '';
  let pending = [];

  function setSpeaking(next) {
    if (speaking === next) return;
    speaking = next;
    onSpeakingChange?.(next);
  }

  function speakNext() {
    if (muted || speaking || pending.length === 0) return;
    if (!synth?.speak || !UtteranceClass) {
      pending = [];
      return;
    }
    const text = pending.shift();
    if (!text) {
      speakNext();
      return;
    }
    const utter = new UtteranceClass(text);
    utter.lang = lang;
    utter.rate = rate;
    utter.pitch = pitch;
    setSpeaking(true);

    const finish = () => {
      if (pending.length > 0 && !muted) {
        speaking = false;
        speakNext();
      } else {
        setSpeaking(false);
      }
    };
    utter.onend = finish;
    utter.onerror = finish;
    synth.speak(utter);
  }

  function enqueueClean(raw) {
    const cleaned = sanitizeSpeechText(raw);
    if (!cleaned || muted) return;
    pending.push(cleaned);
    speakNext();
  }

  function pushToken(token) {
    if (muted || !token) return;
    buffer += String(token);
    const { sentences, rest } = splitCompleteSentences(buffer);
    buffer = rest;
    for (const sentence of sentences) enqueueClean(sentence);
  }

  function flush() {
    if (!buffer.trim()) {
      buffer = '';
      return;
    }
    const tail = buffer;
    buffer = '';
    enqueueClean(tail);
  }

  function cancel() {
    buffer = '';
    pending = [];
    try {
      synth?.cancel?.();
    } catch {
      // ignore browser speechSynthesis cancel errors
    }
    setSpeaking(false);
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    if (muted) cancel();
  }

  return {
    pushToken,
    flush,
    cancel,
    setMuted,
    isMuted: () => muted,
    isSpeaking: () => speaking,
  };
}
