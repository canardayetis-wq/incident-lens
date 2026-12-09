#!/usr/bin/env node
/**
 * Layout check in Grafana (docs/RESULTS-BROWSER.md, "Responsive layout").
 *
 * At one fixed browser viewport (1440×900) it checks the Incident Lens panel twice: at its dashboard width
 * (wide layout), then after dragging the panel's own resize handle in Grafana's edit mode (compact layout).
 * In each layout it checks that nothing overflows horizontally, switches the chart metric (compact),
 * runs a browser-model investigation, clicks Show on chart and verifies the highlight. Nothing is saved:
 * the dashboard edit is discarded at the end.
 *
 * Usage: node scripts/browser-eval/layout.cjs [outDir]   (default docs/screenshots)
 * Env: CHROME_PATH, INCIDENT_LENS_PROFILE (a profile with the model cached), GRAFANA_URL.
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
const URL_ = `${GRAFANA}/d/incident-lens?from=2026-12-05T22:35:00.000Z&to=2026-12-05T22:41:00.000Z&timezone=utc&refresh=`;

/** Panel size, layout, and every element that sticks out of the panel or makes the page scroll sideways. */
const measure = (page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-testid=layout-wide],[data-testid=layout-compact]');
    const r = root.getBoundingClientRect();
    const out = [...root.querySelectorAll('*')]
      .filter((e) => {
        const b = e.getBoundingClientRect();
        return b.width > 0 && (b.right > r.right + 1 || b.left < r.left - 1);
      })
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 30)} ${Math.round(e.getBoundingClientRect().right - r.right)}px`);
    return {
      layout: root.dataset.testid,
      width: Math.round(r.width),
      height: Math.round(r.height),
      panelScrollsSideways: root.scrollWidth > root.clientWidth + 1,
      pageScrollsSideways: document.documentElement.scrollWidth > window.innerWidth + 1,
      outside: out.slice(0, 10),
      charts: [...root.querySelectorAll('svg[role=img]')].map((s) => s.getAttribute('aria-label')),
    };
  });

async function investigate(page) {
  await page.getByRole('radio', { name: 'Browser model' }).click({ force: true });
  await page.waitForFunction(() => document.querySelector('[data-testid=browser-status]')?.getAttribute('data-phase') !== 'checking');
  if ((await page.getByTestId('browser-status').getAttribute('data-phase')) === 'idle') {
    await page.getByRole('button', { name: 'Load model' }).click();
  }
  await page.waitForFunction(() => document.querySelector('[data-testid=browser-status]')?.getAttribute('data-phase') === 'ready', null, { timeout: 20 * 60 * 1000 });
  await page.getByRole('radio', { name: 'selected', exact: true }).click({ force: true });
  const done = page.evaluate(() => new Promise((res) => window.addEventListener('incidentlens:investigation', (e) => res(e.detail), { once: true })));
  await page.getByRole('button', { name: 'Investigate (browser)' }).click();
  const rec = await done;
  const inv = rec.investigation;
  const show = page.getByRole('button', { name: 'Show on chart' });
  let highlight = [];
  if ((await show.count()) > 0) {
    await show.first().click();
    highlight = await page.locator('[data-testid^="highlight-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  }
  return {
    status: inv.status,
    verdict: inv.final?.verdictState,
    accepted: inv.final?.accepted,
    tokens: inv.totals.total,
    wallS: Math.round(rec.wallMs / 100) / 10,
    panelLayout: rec.panel.layout,
    panelWidth: rec.panel.width,
    highlight,
  };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: CHROME,
    headless: !process.argv.includes('--headed'),
    args: ['--enable-unsafe-webgpu'],
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const viewport = page.viewportSize();
  const report = { viewport, url: URL_ };

  await page.goto(URL_, { waitUntil: 'networkidle' });
  await page.getByText('Investigate (', { exact: false }).first().waitFor({ timeout: 60000 });
  report.wide = { before: await measure(page) };
  report.wide.investigation = await investigate(page);
  report.wide.after = await measure(page);
  await page.screenshot({ path: path.join(OUT, 'browser-model-wide.png') });

  // Resize the panel itself in Grafana's edit mode; the viewport stays 1440×900.
  await page.getByRole('button', { name: 'Edit' }).first().click();
  const handle = page.locator('.scene-resize-handle').first();
  await handle.scrollIntoViewIfNeeded();
  const hb = await handle.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x - 560, hb.y + hb.height / 2, { steps: 20 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  await page.locator('[data-testid=layout-compact]').waitFor({ timeout: 10000 });
  await page.locator('[data-testid=layout-compact]').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  report.compact = { before: await measure(page) };
  // The metric switcher swaps the single chart.
  const switched = [];
  for (const m of ['Requests/s', 'p95', 'Error ratio']) {
    await page.getByRole('radio', { name: m, exact: true }).click({ force: true });
    switched.push((await measure(page)).charts.join(','));
  }
  report.compact.metricSwitcher = switched;
  report.compact.investigation = await investigate(page);
  report.compact.after = await measure(page);
  await page.locator('[data-testid=layout-compact]').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: path.join(OUT, 'browser-model-compact.png') });
  await page.getByTestId('incident-status').scrollIntoViewIfNeeded();
  await page.locator('[data-testid=compact-chart]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, 'browser-model-compact-chart.png') });

  // Leave without saving.
  await page.getByRole('button', { name: 'Exit edit' }).click();
  const discard = page.getByRole('button', { name: /Discard/ });
  if (await discard.isVisible().catch(() => false)) {
    await discard.click();
  }
  report.afterDiscard = await measure(page);
  fs.writeFileSync(path.join(OUT, 'layout-check.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  await ctx.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
