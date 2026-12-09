#!/usr/bin/env node
/**
 * Check of the 1.3.2 fixes in Grafana (a code review of 1.3.1 found them), in Chrome with WebGPU and the cached model.
 *
 * 1. Size limit: raw evidence over a long range is refused before the model loads or runs.
 * 2. Inference still works: selected evidence over the 6-minute error-spike window gives an accepted finding.
 * 3. Notice: a range that starts before the traffic shows "Not tested", not "Insufficient data: N of 4".
 *
 * Usage: node scripts/browser-eval/fixes-check.cjs [outDir]   (default docs/screenshots)
 * Env: CHROME_PATH, INCIDENT_LENS_PROFILE, GRAFANA_URL.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const { chromium } = require(path.join(ROOT, 'plugin', 'node_modules', 'playwright-core'));
const GRAFANA = process.env.GRAFANA_URL || 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = process.env.INCIDENT_LENS_PROFILE || path.join(os.tmpdir(), 'incident-lens-browser-profile');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'docs', 'screenshots'));
const dash = (from, to) => `${GRAFANA}/d/incident-lens?from=${from}&to=${to}&timezone=utc&refresh=`;

async function open(page, from, to) {
  await page.goto(dash(from, to));
  await page.waitForSelector('[data-testid=layout-wide],[data-testid=layout-compact]', { timeout: 60000 });
  await page.waitForTimeout(1500);
}

async function chooseBrowser(page, arm) {
  await page.getByRole('radio', { name: 'Browser model' }).click({ force: true });
  await page.waitForFunction(() => document.querySelector('[data-testid=browser-status]')?.getAttribute('data-phase') !== 'checking');
  await page.getByRole('radio', { name: arm, exact: true }).click({ force: true });
}

const panelShot = (page, file) =>
  page.locator('[data-testid=layout-wide],[data-testid=layout-compact]').screenshot({ path: path.join(OUT, file) });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: CHROME,
    headless: true,
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const proxyRequests = [];
  page.on('request', (r) => r.url().includes(':8787') && proxyRequests.push(r.url()));
  const result = { checkedAt: new Date().toISOString() };
  result.plugin = await (await fetch(`${GRAFANA}/api/plugins/canardayetis-incidentlens-panel/settings`)).json().then((j) => j.info.version);

  // 1. Size limit: 22:00–23:20 UTC covers all four scenarios; raw evidence there is far above the limit.
  await open(page, '2026-12-05T22:00:00.000Z', '2026-12-05T23:20:00.000Z');
  await chooseBrowser(page, 'raw');
  const phaseBefore = await page.getByTestId('browser-status').getAttribute('data-phase');
  let events = 0;
  await page.exposeFunction('__countRun', () => (events += 1));
  await page.evaluate(() => window.addEventListener('incidentlens:investigation', () => window.__countRun()));
  await page.getByRole('button', { name: 'Investigate (browser)' }).click();
  const alert = page.getByRole('alert');
  await alert.waitFor({ timeout: 10000 });
  await page.waitForTimeout(3000);
  result.sizeLimit = {
    range: '2026-12-05 22:00–23:20 UTC',
    arm: 'raw',
    alert: (await alert.textContent()).trim(),
    browserPhaseBefore: phaseBefore,
    browserPhaseAfter: await page.getByTestId('browser-status').getAttribute('data-phase'),
    investigationsRun: events,
  };
  await panelShot(page, 'fixes-1.3.2-size-limit.png');

  // 2. Inference still works on the 6-minute error-spike window with selected evidence.
  await open(page, '2026-12-05T22:35:00.000Z', '2026-12-05T22:41:00.000Z');
  await chooseBrowser(page, 'selected');
  if ((await page.getByTestId('browser-status').getAttribute('data-phase')) === 'idle') {
    await page.getByRole('button', { name: 'Load model' }).click();
  }
  await page.waitForFunction(() => document.querySelector('[data-testid=browser-status]')?.getAttribute('data-phase') === 'ready', null, { timeout: 20 * 60 * 1000 });
  const done = page.evaluate(() => new Promise((res) => window.addEventListener('incidentlens:investigation', (e) => res(e.detail), { once: true })));
  await page.getByRole('button', { name: 'Investigate (browser)' }).click();
  const rec = await done;
  const inv = rec.investigation;
  const accepted = (inv.final?.findings ?? []).filter((f) => f.status === 'accepted');
  result.inference = {
    range: '2026-12-05 22:35–22:41 UTC',
    arm: rec.arm,
    status: inv.status,
    verdict: inv.final?.verdict,
    accepted: accepted.map((f) => `${f.endpoint} · ${f.metric}`),
    tokens: { input: inv.totals.input, output: inv.totals.output, total: inv.totals.total, estimated: inv.totals.estimated },
    wallS: Math.round(rec.wallMs / 100) / 10,
    prefillChunk: rec.browser?.prefillChunk,
  };
  if (accepted.length) {
    await page.getByRole('button', { name: 'Show on chart' }).first().click();
    result.inference.highlight = await page.locator('[data-testid^=highlight-]').first().getAttribute('data-testid');
  }

  // 3. Notice: the stage 1 run's traffic starts about 11:27:44 UTC, so 11:20–11:32 has partial traffic.
  await open(page, '2026-12-05T11:20:00.000Z', '2026-12-05T11:32:00.000Z');
  const text = await page.locator('[data-testid=layout-wide]').innerText();
  result.notice = {
    range: '2026-12-05 11:20–11:32 UTC',
    insufficientNoticeShown: /Insufficient data:/.test(text),
    notTested: (await page.getByTestId('untested').count()) ? (await page.getByTestId('untested').innerText()).trim() : null,
  };
  await panelShot(page, 'fixes-1.3.2-notice.png');

  result.aiProxyRequests = proxyRequests.length;
  fs.writeFileSync(path.join(OUT, 'fixes-1.3.2-check.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  await ctx.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
