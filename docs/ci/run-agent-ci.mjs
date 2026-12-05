import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startStaticServer } from './server.mjs';
import { ensureSpeechFixture } from './fixture.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(__dirname, '.cache');

async function startMockAgentBackend() {
  const requests = [];
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Agent-Token',
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', model: 'ci-mock-agent', mcp_tools_count: 1 }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/chat/stream') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const payload = JSON.parse(body || '{}');
        requests.push(payload);
        res.writeHead(200, {
          ...cors,
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });
        const emit = (ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
        emit('status', { kind: 'tool', name: 'mcp_ping', state: 'start' });
        emit('status', { kind: 'tool', name: 'mcp_ping', state: 'end' });
        emit('token', { text: 'Heard: ' });
        emit('token', { text: payload.message || '' });
        emit('done', { thread_id: payload.thread_id || 'ci' });
        res.end();
      });
      return;
    }
    res.writeHead(404, cors);
    res.end('Not Found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function runStage2Suite(context, baseUrl) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const started = Date.now();
  try {
    await page.goto(`${baseUrl}/tests/agent-phase1-bridge.test.html`, { waitUntil: 'domcontentloaded' });
    const summary = page.locator('.test-summary[data-status]');
    await summary.waitFor({ state: 'visible', timeout: 60_000 });
    const status = await summary.getAttribute('data-status');
    const text = (await summary.textContent())?.trim() || '';
    const failures = await page.locator('.test-row.fail').allTextContents();
    if (status !== 'pass' || pageErrors.length > 0) {
      throw new Error(`Stage 2 failed (${text})\n${[...failures, ...pageErrors].join('\n')}`);
    }
    console.log(`PASS  /tests/agent-phase1-bridge.test.html — ${text} (${Date.now() - started} ms)`);
  } finally {
    await page.close();
  }
}

async function runStage3E2E(context, baseUrl, backend, fixture) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const started = Date.now();
  try {
    const url = `${baseUrl}/agent.html?backend=${encodeURIComponent(backend.url)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-role="agent-status"][data-agent="ok"]', { timeout: 15_000 });

    await page.click('[data-role="live-btn"]');
    await page.waitForSelector('#voice-agent-app[data-state="live"]', { timeout: 180_000 });

    await page.waitForSelector('.activity-pill[data-kind="tool"][data-state="end"]', { timeout: 90_000 });
    await page.waitForFunction(
      () => (document.querySelector('.chat-msg.assistant .chat-body')?.textContent || '').includes('Heard:'),
      { timeout: 30_000 },
    );

    const reply = (await page.locator('.chat-msg.assistant .chat-body').first().textContent())?.trim() || '';
    await page.click('[data-role="live-btn"]');
    await page.waitForSelector('#voice-agent-app[data-state="ready"]', { timeout: 60_000 });

    if (backend.requests.length === 0) throw new Error('Expected POST /api/chat/stream request.');
    if (pageErrors.length > 0) throw new Error(`Page errors: ${pageErrors.join('; ')}`);
    console.log(
      `PASS  /agent.html voice-to-agent E2E [${fixture.engine}] -> "${reply}" (${Date.now() - started} ms)`,
    );
  } finally {
    await page.close();
  }
}

async function main() {
  const fixture = await ensureSpeechFixture(CACHE_DIR);
  const staticServer = await startStaticServer(ROOT_DIR);
  const mockBackend = await startMockAgentBackend();
  console.log(`Static: ${staticServer.url} | Mock Agent: ${mockBackend.url} | Fixture: ${fixture.engine}`);

  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture.wavPath}`,
    ],
  });

  try {
    const context = await browser.newContext({ permissions: ['microphone'] });
    await runStage2Suite(context, staticServer.url);
    await runStage3E2E(context, staticServer.url, mockBackend, fixture);
    await context.close();
    console.log('\nALL AGENT CI CHECKS PASSED.');
  } finally {
    await browser.close();
    await mockBackend.close();
    await staticServer.close();
  }
}

main().catch((err) => {
  console.error(`\nAGENT CI FAILED:\n${err?.stack || err}`);
  process.exit(1);
});
