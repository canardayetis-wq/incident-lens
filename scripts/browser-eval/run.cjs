#!/usr/bin/env node
/**
 * Browser-model evaluation through the Grafana panel (docs/RESULTS-BROWSER.md).
 *
 * For each pinned scenario it opens the Incident Lens dashboard on the scenario's window, selects the
 * "Browser model" provider, and clicks Investigate once per evidence method. The panel builds the
 * evidence, runs the model in the page on WebGPU, validates the answer and publishes the record
 * (window event "incidentlens:investigation"). This script only clicks and saves what the panel reports.
 *
 * Output: runs/browser-eval/<UTC>/<incident>/ with config.json, arm-<arm>.json, summary.json (the shape
 * eval/score.ts reads), a screenshot, and <incident>.score.json from the unchanged scorer.
 * The snapshot fingerprint is written only when every arm's evidence text hashes to the evidence the
 * Claude Code benchmark built from that pinned snapshot; otherwise the scorer refuses the folder.
 *
 * Usage (from the project root, Grafana running with plugin 1.3.0):
 *   node scripts/browser-eval/run.cjs [--scenarios error-spike,traffic-surge,db-slowdown,normal] [--arms raw,summary,selected] [--headed]
 * Safety (docs/RESULTS-BROWSER.md): with the model library's 1,024-token prefill step, raw investigations (about 13k
 * prompt tokens) crashed the 16 GB test Mac twice. The panel now prefills 256 tokens per GPU step for every method;
 * this script refuses to run if that setting is not in effect, runs raw last in each scenario, and closes Chrome
 * (and stops) when macOS reports less than MIN_FREE_PERCENT (default 20) free memory.
 * Env: CHROME_PATH (default: macOS Google Chrome), INCIDENT_LENS_PROFILE (browser profile that caches the model),
 *      GRAFANA_URL (default http://localhost:3000).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const { chromium } = require(path.join(ROOT, 'plugin', 'node_modules', 'playwright-core'));

const GRAFANA = process.env.GRAFANA_URL || 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = process.env.INCIDENT_LENS_PROFILE || path.join(os.tmpdir(), 'incident-lens-browser-profile');
const MODEL = 'Qwen2.5-3B-Instruct-q4f16_1-MLC';
const PREFILL_CHUNK = 256;
const MIN_FREE = Number(process.env.MIN_FREE_PERCENT || 20);

/** macOS memory guard: kern.memorystatus_level is the system-wide free-memory percentage. */
const freePercent = () => {
  try {
    return Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_level'], { encoding: 'utf8' }).trim());
  } catch {
    return null;
  }
};
let minFree = 100;
let tripped = null;
function startGuard() {
  return setInterval(() => {
    const f = freePercent();
    if (f === null) {
      return;
    }
    minFree = Math.min(minFree, f);
    if (f < MIN_FREE && !tripped) {
      tripped = `free memory ${f}% < ${MIN_FREE}%`;
      console.error(`MEMORY GUARD: ${tripped}; closing Chrome`);
      try {
        execFileSync('pkill', ['-f', PROFILE]);
      } catch {}
    }
  }, 500);
}

/** The Claude Code benchmark runs whose config.json records the evidence hashes per arm for each pinned snapshot. */
const SCENARIOS = {
  'error-spike': {
    incident: 'error-spike-2026-12-05T22-28-51-591Z',
    reference: 'runs/bench/error-spike-2026-12-05T22-28-51-591Z/2026-12-06T16-21-54-856Z',
    arms: ['summary', 'selected', 'raw'],
  },
  'traffic-surge': {
    incident: 'traffic-surge-2026-12-05T22-40-50-363Z',
    reference: 'runs/bench/traffic-surge-2026-12-05T22-40-50-363Z/2026-12-06T16-35-40-972Z',
    arms: ['selected', 'summary', 'raw'],
  },
  'db-slowdown': {
    incident: 'db-slowdown-2026-12-05T22-52-49-623Z',
    reference: 'runs/bench/db-slowdown-2026-12-05T22-52-49-623Z/2026-12-06T16-36-21-288Z',
    arms: ['summary', 'selected', 'raw'],
  },
  normal: {
    incident: 'normal-2026-12-05T23-04-49-270Z',
    reference: 'runs/bench/normal-2026-12-05T23-04-49-270Z/2026-12-06T16-36-56-992Z',
    arms: ['selected', 'summary', 'raw'],
  },
};

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

/** One summary row per arm, in the shape bench/runner.ts writes and eval/score.ts reads. */
function summaryRow(arm, rec) {
  const inv = rec.investigation;
  const t = inv.totals;
  const results = inv.calls.map((c) => c.result).filter(Boolean);
  const models = [...new Set(results.map((r) => r.model))];
  const final = inv.final;
  const speeds = results.map((r) => r.runtime || {});
  return {
    arm,
    status: inv.status,
    complete: t.complete,
    calls: t.calls,
    inputTokens: t.input,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    outputTokens: t.output,
    totalTokens: t.total,
    unresolvedCalls: t.unresolvedCalls,
    wallMs: Math.round(rec.wallMs),
    apiMs: Math.round(t.latencyMs),
    turns: null,
    models,
    modelMatches: results.length > 0 && models.length === 1 && models[0] === MODEL,
    verdict: final ? final.verdict : null,
    verdictState: final ? final.verdictState : null,
    accepted: final ? final.accepted : 0,
    rejected: final ? final.rejected : 0,
    unsupportedNumbers: final ? final.unsupportedNumbers : 0,
    followUp: inv.followUp.status,
    evidenceChars: inv.doc.text.length,
    notionalCostUsd: null,
    tokenSource: 'runtime (WebLLM usage)',
    prefillTokensPerS: speeds.map((s) => s.prefillTokensPerS ?? null),
    decodeTokensPerS: speeds.map((s) => s.decodeTokensPerS ?? null),
    timeToFirstTokenS: speeds.map((s) => s.timeToFirstTokenS ?? null),
    error: inv.calls.find((c) => c.error)?.error,
  };
}

async function main() {
  const names = (arg('--scenarios') || Object.keys(SCENARIOS).join(',')).split(',');
  const headless = !process.argv.includes('--headed');
  const armFilter = (arg('--arms') || 'raw,summary,selected').split(',');
  const guard = startGuard();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outRoot = path.join(ROOT, 'runs', 'browser-eval', stamp);
  fs.mkdirSync(outRoot, { recursive: true });
  const fixtures = readJson('fixtures/scenarios.json');
  const fixtureList = Array.isArray(fixtures) ? fixtures : fixtures.scenarios;

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: CHROME,
    headless,
    args: ['--enable-unsafe-webgpu'],
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const browserVersion = ctx.browser()?.version() ?? null;
  let phase = 'setup';
  const requests = [];
  page.on('request', (r) => requests.push({ phase, method: r.method(), url: r.url() }));

  const pluginVersion = await (await fetch(`${GRAFANA}/api/plugins/canardayetis-incidentlens-panel/settings`)).json();
  const grafanaHealth = await (await fetch(`${GRAFANA}/api/health`)).json();
  const overview = [];

  for (const name of names) {
    const sc = SCENARIOS[name];
    if (!sc) {
      throw new Error(`unknown scenario ${name}`);
    }
    const ref = readJson(`${sc.reference}/config.json`);
    sc.arms = sc.arms.filter((a) => armFilter.includes(a));
    const fixture = fixtureList.find((f) => f.incident === sc.incident);
    const dir = path.join(outRoot, sc.incident);
    fs.mkdirSync(dir, { recursive: true });

    phase = `${name}:page`;
    // refresh= (empty) turns the dashboard's auto-refresh off, so no query runs during inference.
    const url = `${GRAFANA}/d/incident-lens?from=${ref.from}&to=${ref.to}&timezone=utc&refresh=`;
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.getByText('Investigate (', { exact: false }).first().waitFor({ timeout: 60000 });
    await page.getByRole('radio', { name: 'Browser model' }).click({ force: true });
    const status = page.getByTestId('browser-status');
    await page.waitForFunction(() => document.querySelector('[data-testid=browser-status]')?.getAttribute('data-phase') !== 'checking');
    const p0 = await status.getAttribute('data-phase');
    if (p0 === 'unsupported') {
      throw new Error(`browser model unsupported: ${await status.innerText()}`);
    }
    phase = `${name}:load`;
    if (p0 === 'idle') {
      await page.getByRole('button', { name: 'Load model' }).click();
    }
    await page.waitForFunction(
      () => ['ready', 'error'].includes(document.querySelector('[data-testid=browser-status]')?.getAttribute('data-phase')),
      null,
      { timeout: 20 * 60 * 1000 }
    );
    if ((await status.getAttribute('data-phase')) === 'error') {
      throw new Error(`model load failed: ${await status.innerText()}`);
    }

    const records = {};
    const memory = {};
    const highlighted = {};
    for (const arm of sc.arms) {
      phase = `${name}:${arm}`;
      minFree = 100;
      await page.getByRole('radio', { name: arm, exact: true }).click({ force: true });
      const done = page.evaluate(
        () =>
          new Promise((res) =>
            window.addEventListener('incidentlens:investigation', (e) => res(e.detail), { once: true })
          )
      );
      await page.getByRole('button', { name: 'Investigate (browser)' }).click();
      const rec = await done;
      records[arm] = rec;
      memory[arm] = { minFreePercent: minFree, guardPercent: MIN_FREE };
      if (rec.browser?.prefillChunk?.applied !== PREFILL_CHUNK) {
        throw new Error(`prefill step not in effect: ${JSON.stringify(rec.browser?.prefillChunk)}`);
      }
      const t = rec.investigation.totals;
      console.log(
        `${name} ${arm}: ${rec.investigation.status} ${rec.investigation.final?.verdictState ?? '-'} ` +
          `acc ${rec.investigation.final?.accepted ?? 0} rej ${rec.investigation.final?.rejected ?? 0} ` +
          `tokens ${t.input}+${t.output}=${t.total} calls ${t.calls} ${(rec.wallMs / 1000).toFixed(1)} s`
      );
      writeJson(path.join(dir, `arm-${arm}.json`), {
        ...rec.investigation,
        panel: rec.panel,
        browser: rec.browser,
        startedAt: rec.startedAt,
        wallMs: rec.wallMs,
      });
      fs.writeFileSync(path.join(dir, `${arm}.evidence.txt`), rec.investigation.doc.text);
      // Show on chart for the first accepted finding, as a user would.
      const show = page.getByRole('button', { name: 'Show on chart' });
      highlighted[arm] = null;
      if ((await show.count()) > 0) {
        await show.first().click();
        highlighted[arm] = await page.locator('[data-testid^="highlight-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
        await page.screenshot({ path: path.join(dir, `panel-${arm}.png`) });
      }
    }
    await page.screenshot({ path: path.join(dir, 'panel.png') });

    const evidence = sc.arms.map((arm) => {
      const text = records[arm].investigation.doc.text;
      const expected = ref.evidence.find((e) => e.arm === arm);
      return { arm, chars: text.length, sha256: sha256(text), benchSha256: expected?.sha256, matchesBench: sha256(text) === expected?.sha256 };
    });
    const allMatch = evidence.every((e) => e.matchesBench);
    const first = records[sc.arms[0]];
    writeJson(path.join(dir, 'config.json'), {
      experiment: 'browser model through the Grafana panel (separate from the Claude Code benchmark)',
      incident: sc.incident,
      // Pinned only when the panel built byte-identical evidence to the benchmark's pinned snapshot.
      snapshotSha256: allMatch ? fixture.snapshotSha256 : 'evidence differs from the pinned snapshot',
      evidenceMatchesPinnedSnapshot: allMatch,
      from: ref.from,
      to: ref.to,
      provider: 'webllm',
      model: MODEL,
      settings: first.browser.settings,
      adapter: first.browser.adapter,
      modelLoad: { loadMs: Math.round(first.browser.loadMs), fromCache: first.browser.fromCache, note: 'once per page load, not part of any investigation' },
      browser: { name: 'Google Chrome', version: browserVersion, headless },
      grafana: grafanaHealth.version,
      plugin: pluginVersion.info?.version,
      panelLayout: first.panel.layout,
      armOrder: sc.arms,
      armsNotRun: ['raw', 'summary', 'selected'].filter((a) => !sc.arms.includes(a)),
      memory,
      safety: 'prefill 256 tokens per GPU step (compiled 1,024); raw last; Chrome closed below the free-memory guard',
      evidence,
      startedAt: first.startedAt,
      showOnChart: highlighted,
    });
    writeJson(path.join(dir, 'summary.json'), sc.arms.map((arm) => summaryRow(arm, records[arm])));

    let score = null;
    if (allMatch) {
      const out = execFileSync('deno', ['run', '--config', 'bench/deno.json', '--allow-read', 'eval/score.ts', dir], { cwd: ROOT, encoding: 'utf8' });
      score = JSON.parse(out);
      writeJson(path.join(outRoot, `${sc.incident}.score.json`), score);
    }
    overview.push({ name, incident: sc.incident, loadMs: first.browser.loadMs, fromCache: first.browser.fromCache, rows: sc.arms.map((arm) => summaryRow(arm, records[arm])), score, allMatch, highlighted });
  }

  const own = (u) => u.startsWith(GRAFANA);
  const investigating = requests.filter((r) => /:(raw|summary|selected)$/.test(r.phase));
  const net = {
    total: requests.length,
    aiProxyRequests: requests.filter((r) => r.url.includes(':8787')).length,
    duringInvestigations: {
      total: investigating.length,
      nonGrafana: investigating.filter((r) => !own(r.url)).map((r) => `${r.method} ${r.url}`),
      grafana: investigating.filter((r) => own(r.url)).map((r) => `${r.method} ${r.url.replace(GRAFANA, '')}`),
    },
    modelFileHosts: [...new Set(requests.filter((r) => r.phase.endsWith(':load') && !own(r.url)).map((r) => new URL(r.url).host))],
  };
  writeJson(path.join(outRoot, 'network.json'), net);
  writeJson(path.join(outRoot, 'overview.json'), overview);
  console.log(`ai-proxy requests: ${net.aiProxyRequests}; requests during investigations: ${investigating.length} (non-Grafana ${net.duringInvestigations.nonGrafana.length})`);
  console.log(`output: ${path.relative(ROOT, outRoot)}`);
  clearInterval(guard);
  await ctx.close();
}

main().catch((e) => {
  console.error(tripped ? `stopped by the memory guard (${tripped})` : '', e);
  process.exit(1);
});
