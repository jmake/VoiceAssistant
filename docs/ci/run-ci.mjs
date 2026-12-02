import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startStaticServer } from './server.mjs';
import { ensureSpeechFixture } from './fixture.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(__dirname, '.cache');
const REALTIME_ONLY = process.argv.includes('--realtime-only');

const HTML_TEST_SUITES = [
  '/tests/phase1-audio.test.html',
  '/tests/phase2-whisper.test.html',
  '/tests/phase3-ui.test.html',
  '/tests/phase4-integration.test.html',
  '/tests/live-phase1-audio.test.html',
  '/tests/live-phase2-session.test.html',
  '/tests/live-phase3-app.test.html',
];

async function runHtmlSuite(context, baseUrl, route) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const started = Date.now();
  try {
    await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
    const summary = page.locator('.test-summary[data-status]');
    await summary.waitFor({ state: 'visible', timeout: 180_000 });

    const status = await summary.getAttribute('data-status');
    const summaryText = (await summary.textContent())?.trim() || '';
    const failures = await page.locator('.test-row.fail').allTextContents();

    if (status !== 'pass' || pageErrors.length > 0) {
      throw new Error(
        `${route} failed (${summaryText})\n` +
        [...failures, ...pageErrors].map((line) => `  - ${line.trim()}`).join('\n'),
      );
    }
    console.log(`PASS  ${route} — ${summaryText} (${Date.now() - started} ms)`);
  } finally {
    await page.close();
  }
}

async function runLandingCheck(context, baseUrl) {
  const page = await context.newPage();
  const started = Date.now();
  try {
    await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => !document.getElementById('backend-badge')?.textContent?.includes('—'),
      { timeout: 15_000 },
    );
    const liveSelected = await page.getAttribute('[data-tab="live"]', 'aria-selected');
    const initialSrc = await page.getAttribute('#mode-frame', 'src');
    if (liveSelected !== 'true' || !initialSrc?.includes('live.html')) {
      throw new Error(`Expected Live tab active by default, got ${liveSelected} / ${initialSrc}`);
    }

    await page.click('[data-tab="recording"]');
    const recSrc = await page.getAttribute('#mode-frame', 'src');
    if (!recSrc?.includes('standard.html')) {
      throw new Error(`Expected Recording tab to load standard.html, got ${recSrc}`);
    }

    await page.click('#tests-btn');
    const linkCount = await page.locator('#tests-dialog[open] .test-links a').count();
    if (linkCount !== 7) {
      throw new Error(`Expected 7 test links in dialog, got ${linkCount}`);
    }
    await page.click('#tests-close');
    console.log(`PASS  /index.html landing tabs + dialog (${Date.now() - started} ms)`);
  } finally {
    await page.close();
  }
}

async function runRealtimeE2E(context, baseUrl, fixture) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const started = Date.now();
  try {
    await page.goto(`${baseUrl}/live.html`, { waitUntil: 'domcontentloaded' });
    await page.click('[data-role="live-btn"]');
    await page.waitForSelector('#live-stt-app[data-state="live"]', { timeout: 180_000 });

    await page.waitForFunction(
      () => parseInt(document.querySelector('[data-role="meter-label"]')?.textContent || '0', 10) > 0,
      { timeout: 15_000 },
    );

    await page.waitForFunction(
      () => (document.querySelector('[data-role="committed"]')?.textContent || '').trim().length > 0,
      { timeout: 90_000 },
    );

    const committed = (await page.locator('[data-role="committed"]').textContent())?.trim() || '';
    await page.click('[data-role="live-btn"]');
    await page.waitForSelector('#live-stt-app[data-state="ready"]', { timeout: 60_000 });

    const meterAfterStop = (await page.locator('[data-role="meter-label"]').textContent())?.trim();
    if (meterAfterStop !== '0%') {
      throw new Error(`Expected mic meter 0% after stop, got ${meterAfterStop}`);
    }
    if (pageErrors.length > 0) {
      throw new Error(`Page errors during realtime E2E: ${pageErrors.join('; ')}`);
    }
    if (fixture.hasSpeech && !/hello|world|test|speech|recogni/i.test(committed)) {
      throw new Error(`Realtime transcript did not match expected speech. Got: "${committed}"`);
    }

    const backend = (await page.locator('[data-role="device"]').textContent())?.trim();
    console.log(
      `PASS  /live.html realtime E2E [${backend}, ${fixture.engine}] -> "${committed}" (${Date.now() - started} ms)`,
    );
  } finally {
    await page.close();
  }
}

async function main() {
  const fixture = await ensureSpeechFixture(CACHE_DIR);
  const server = await startStaticServer(ROOT_DIR);
  console.log(`Server: ${server.url} | Fixture: ${fixture.engine} (${path.basename(fixture.wavPath)})`);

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
    if (!REALTIME_ONLY) {
      for (const route of HTML_TEST_SUITES) {
        await runHtmlSuite(context, server.url, route);
      }
    }
    await runLandingCheck(context, server.url);
    await runRealtimeE2E(context, server.url, fixture);
    await context.close();
    console.log('\nALL CI CHECKS PASSED.');
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error(`\nCI FAILED:\n${err?.stack || err}`);
  process.exit(1);
});
