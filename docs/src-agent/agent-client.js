export function createSseParser(onEvent) {
  let buffer = '';

  function emitBlock(block) {
    const trimmed = block.trim();
    if (!trimmed) return;
    let eventName = 'message';
    const dataLines = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n');
    let data = raw;
    try {
      data = JSON.parse(raw);
    } catch {
      // keep raw string payload
    }
    onEvent?.({ event: eventName, data });
  }

  function feed(chunk) {
    buffer += String(chunk || '').replace(/\r\n/g, '\n');
    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      emitBlock(block);
      idx = buffer.indexOf('\n\n');
    }
  }

  function flush() {
    if (buffer.trim()) emitBlock(buffer);
    buffer = '';
  }

  return { feed, flush };
}

function defaultThreadId() {
  if (globalThis.crypto?.randomUUID) return `voice-${globalThis.crypto.randomUUID()}`;
  return `voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createAgentClient(options = {}) {
  const baseUrl = String(options.baseUrl || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
  const callbacks = options.callbacks || {};

  let apiToken = String(options.apiToken || '');
  let threadId = String(options.threadId || defaultThreadId());
  let policy = options.policy === 'interrupt' ? 'interrupt' : 'queue';
  let activeController = null;
  let streaming = false;
  let queue = [];

  function headers() {
    const out = { 'Content-Type': 'application/json' };
    if (apiToken) out['X-Agent-Token'] = apiToken;
    return out;
  }

  function dispatchEvent({ event, data }) {
    if (event === 'status') callbacks.onStatus?.(data);
    else if (event === 'token') callbacks.onToken?.(data?.text ?? '');
    else if (event === 'done') callbacks.onDone?.(data || { thread_id: threadId });
    else if (event === 'error') callbacks.onError?.(new Error(data?.message || 'Agent stream error'));
  }

  async function executeTurn(message) {
    const controller = new AbortController();
    activeController = controller;
    streaming = true;
    callbacks.onTurnStart?.({ message, threadId });

    let reply = '';
    try {
      const res = await fetchImpl(`${baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ thread_id: threadId, message }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Agent backend returned HTTP ${res.status}`);
      if (!res.body?.getReader) throw new Error('Streaming response body unavailable');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser((frame) => {
        if (frame.event === 'token') reply += frame.data?.text ?? '';
        dispatchEvent(frame);
      });

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }));
      }
      parser.feed(decoder.decode());
      parser.flush();
      return { text: reply, cancelled: false, threadId };
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        callbacks.onCancel?.({ message, threadId });
        return { text: reply, cancelled: true, threadId };
      }
      callbacks.onError?.(err);
      throw err;
    } finally {
      if (activeController === controller) activeController = null;
      streaming = false;
      callbacks.onTurnEnd?.({ message, threadId });
      drainQueue();
    }
  }

  function drainQueue() {
    if (streaming || queue.length === 0) return;
    const next = queue.shift();
    executeTurn(next.message).then(next.resolve, next.reject);
  }

  function send(rawMessage) {
    const message = String(rawMessage || '').trim();
    if (!message) return Promise.resolve({ text: '', cancelled: false, threadId });

    if (streaming && policy === 'interrupt') {
      cancel();
    }
    if (streaming) {
      return new Promise((resolve, reject) => {
        queue.push({ message, resolve, reject });
      });
    }
    return executeTurn(message);
  }

  function cancel() {
    for (const item of queue) item.resolve({ text: '', cancelled: true, threadId });
    queue = [];
    if (activeController) {
      const ctrl = activeController;
      activeController = null;
      ctrl.abort();
    }
  }

  async function health() {
    const res = await fetchImpl(`${baseUrl}/health`, { method: 'GET' });
    if (!res.ok) throw new Error(`Health check failed with HTTP ${res.status}`);
    return res.json();
  }

  return {
    send,
    cancel,
    health,
    setPolicy: (p) => { policy = p === 'interrupt' ? 'interrupt' : 'queue'; },
    setApiToken: (t) => { apiToken = String(t || ''); },
    setThreadId: (id) => { if (id) threadId = String(id); },
    getThreadId: () => threadId,
    isStreaming: () => streaming,
    getQueueLength: () => queue.length,
  };
}
