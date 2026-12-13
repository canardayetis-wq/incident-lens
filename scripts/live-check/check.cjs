// Can Arda Yetiş
// End-to-end check of the data source, the WebSocket stream and the Live Requests panel in a real
// Grafana and Chrome. Needs the running stack (../../stack) with sample traffic. It injects a short
// fault, freezes the proxy for up to 25 s and adds a broken data source, and undoes all three.
// Needs Google Chrome and the packages of ../../plugin (npm ci).
//   node scripts/live-check/check.cjs [outDir]
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const { chromium } = require(path.join(root, 'plugin/node_modules/playwright-core'));

const GRAFANA = 'http://localhost:3000';
const ADMIN = 'http://localhost:9091';
const out = process.argv[2] ?? path.join(root, 'docs/screenshots');
const compose = (...args) =>
  execFileSync('docker', ['compose', ...args], { cwd: path.join(root, 'stack'), stdio: 'pipe' }).toString();
const api = async (method, url, body) => {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(ok ? 'ok  ' : 'FAIL', name, detail ?? '');
};

(async () => {
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1250 }, colorScheme: 'dark' });
  const sockets = [];
  const messages = [];
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/api/v1/stream')) return;
    sockets.push(ws.url());
    ws.on('framereceived', ({ payload }) => messages.push(JSON.parse(payload)));
  });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const live = page.getByTestId('live-requests');
  const requests = async () => Number((await live.innerText()).match(/· (\d+) requests?/)?.[1]);
  const lastSeq = () => messages.flatMap((m) => m.events ?? []).reduce((max, e) => Math.max(max, e.seq), 0);
  const shot = (name) => page.screenshot({ path: path.join(out, name) });

  // The faults that were active before (the sample traffic's) come back at the end.
  const before = (await api('GET', `${ADMIN}/__chaos`)).body.rules;
  const restore = () => {
    const rules = before
      .filter((r) => !r.expiresAt || r.expiresAt > Date.now())
      .map((r) => ({ ...r, ttlSec: r.expiresAt && Math.max(0.1, (r.expiresAt - Date.now()) / 1000) }));
    return api('PUT', `${ADMIN}/__chaos`, { rules });
  };

  try {
    // 1. REST API through Grafana's data source proxy
    const base = `${GRAFANA}/api/datasources/proxy/uid/tasks-events/api/v1`;
    const now = Date.now();
    const series = await api('GET', `${base}/series?from=${now - 120000}&to=${now}&step=15000&metric=rate`);
    check('REST time series', series.status === 200 && series.body.series.length > 0, `${series.body.series?.length} series`);
    const rows = await api('GET', `${base}/requests?from=${now - 120000}&to=${now}&limit=5&order=slowest`);
    check('REST request table', rows.body.rows?.length === 5, `${rows.body.matched} matching`);
    const bad = await api('GET', `${base}/series?from=1&to=2&metric=nope`);
    check('REST refuses a bad parameter', bad.status === 400 && bad.body.field === 'metric', bad.body.error);

    // 2. Data source settings: Save & test
    await page.goto(`${GRAFANA}/connections/datasources/edit/tasks-events`);
    await page.getByRole('button', { name: /^(Save & test|Test)$/ }).click();
    const tested = page.getByText(/REST API and live stream work/);
    await tested.waitFor({ timeout: 15000 });
    check('Save & test', true, await tested.innerText());
    await shot('datasource-config.png');

    // 3. The live dashboard
    sockets.length = 0;
    await page.goto(`${GRAFANA}/d/live-requests`);
    await live.getByText('LIVE', { exact: true }).waitFor({ timeout: 20000 });
    const newest = () => page.getByRole('table', { name: 'Latest requests' }).getByRole('row').first().innerText();
    const first = await newest();
    await sleep(3000);
    check('panel updates from the WebSocket', sockets.length === 1 && (await newest()) !== first, sockets[0]);

    // 4. An error burst
    // 503, because the sample traffic's own faults answer 500.
    const cursor = lastSeq();
    await api('PUT', `${ADMIN}/__chaos`, { rules: [{ method: 'POST', route: '/api/tasks', status: 503, ttlSec: 20 }] });
    const started = Date.now();
    // Wait for a 503 from after the switch, then for its own row: an earlier run's 503 may still be listed.
    const isFresh = (e) => e.seq > cursor && e.status === 503 && e.method === 'POST' && e.route === '/api/tasks';
    const find = () => messages.flatMap((m) => m.events ?? []).find(isFresh);
    while (!find() && Date.now() - started < 10000) await sleep(50);
    const fresh = find();
    const clock = fresh && new Date(fresh.time).toISOString().slice(14, 23); // minutes to milliseconds, the same in every time zone of whole hours
    await page.getByRole('table', { name: 'Latest requests' }).getByRole('row').filter({ hasText: clock }).filter({ hasText: '503' }).first().waitFor({ timeout: 10000 });
    check('a new fault appears live', fresh, `${((Date.now() - started) / 1000).toFixed(1)} s after it was switched on, request ${fresh.seq}`);
    await live.getByRole('button', { name: /Zoom to errors/ }).waitFor({ timeout: 30000 });
    await sleep(12000);
    await page.mouse.move(700, 60);
    await shot('live-requests-dashboard.png');

    // 5. Pause and filter
    await live.getByRole('button', { name: 'Pause' }).click();
    const held = await requests();
    await sleep(3000);
    check('pause holds the panel', (await requests()) === held && (await live.getByText('PAUSED').count()) === 1);
    await live.getByRole('button', { name: /^Resume \(\d+ new\)$/ }).click();
    await live.getByRole('button', { name: 'POST /api/tasks' }).click();
    await live.getByRole('checkbox', { name: 'Errors only' }).check();
    const statuses = await page.getByRole('table', { name: 'Latest requests' }).locator('td:nth-child(2)').allInnerTexts();
    check('endpoint and error filters', statuses.length > 0 && statuses.every((s) => s[0] === '5'), `${statuses.length} rows`);

    // 6. From the live burst to the dashboard time range
    await live.getByRole('button', { name: /Zoom to errors/ }).click();
    await page.waitForURL(/from=20\d\d-/, { timeout: 5000 });
    check('Zoom to errors sets the time range', true, decodeURIComponent(new URL(page.url()).search));

    // 7. A dashboard variable reaches the stream
    sockets.length = 0;
    await page.goto(`${GRAFANA}/d/live-requests?var-route=${encodeURIComponent('/health')}`);
    await live.getByText('LIVE', { exact: true }).waitFor({ timeout: 20000 });
    await sleep(1500);
    const endpoints = await live.getByRole('table', { name: 'Endpoints' }).getByRole('button').allInnerTexts();
    check('variable filters the stream', endpoints.join() === 'GET /health' && sockets.at(-1).includes('route=%2Fhealth'), sockets.at(-1));

    // 8. A frozen server: noticed, retried, and resumed after the last event
    await page.goto(`${GRAFANA}/d/live-requests?refresh=`);
    await live.getByText('LIVE', { exact: true }).waitFor({ timeout: 20000 });
    const known = messages.filter((m) => m.type === 'hello').at(-1);
    const start = messages.indexOf(known);
    // Five requests no other client makes: their route is "other". They wait until the proxy runs again.
    const KNOWN = 5;
    let batch = [];
    compose('pause', 'proxy');
    const lastBefore = lastSeq();
    try {
      batch = Array.from({ length: KNOWN }, () => fetch('http://localhost:8080/live-check'));
      await live.getByText('RECONNECTING').waitFor({ timeout: 25000 });
      await shot('live-requests-reconnecting.png');
      // Keep the browser away until the proxy has answered the batch, so it must come from the history.
      await page.context().setOffline(true);
    } finally {
      compose('unpause', 'proxy');
    }
    await Promise.all(batch);
    await page.context().setOffline(false);
    await live.getByText('LIVE', { exact: true }).waitFor({ timeout: 40000 });
    await sleep(3000);
    const since = messages.slice(start).filter((m) => m.events);
    const resumed = since.filter((m) => m.type === 'hello').slice(1).find((m) => m.resumed);
    const seqs = since.flatMap((m) => m.events.map((e) => e.seq));
    // The history may hold the batch of an earlier run, so count only what came after the pause.
    const ofBatch = (events) => events.filter((e) => e.seq > lastBefore && e.route === 'other').length;
    const total = ofBatch(since.flatMap((m) => m.events));
    const replayed = ofBatch(resumed?.events ?? []);
    const continuous = seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1);
    check(
      'resumes without a lost or repeated request',
      resumed && since.every((m) => m.dropped === 0) && continuous && total === KNOWN && replayed === KNOWN,
      `requests ${seqs[0]}–${seqs.at(-1)}, each once; ${replayed} of ${KNOWN} made while frozen were in the ${resumed?.events.length} sent on resume`
    );

    // 9. An unreachable API is explained in the panel and in the settings
    await api('POST', `${GRAFANA}/api/datasources`, {
      name: 'live-check-broken', uid: 'live-check-broken', type: 'canardayetis-tasksevents-datasource',
      access: 'proxy', url: 'http://proxy:9999',
    });
    await page.goto(`${GRAFANA}/connections/datasources/edit/live-check-broken`);
    await page.getByRole('button', { name: /^(Save & test|Test)$/ }).click();
    const message = page.getByText(/events API cannot be reached/).first();
    await message.waitFor({ timeout: 20000 });
    check('unreachable API is explained', true, await message.innerText());

    check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
  } catch (e) {
    check('run completed', false, e.message.split('\n')[0]);
    await shot('live-check-failure.png');
  } finally {
    await restore();
    await fetch(`${GRAFANA}/api/datasources/uid/live-check-broken`, { method: 'DELETE' });
    await browser.close();
  }
  writeFileSync(path.join(out, 'live-check.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2) + '\n');
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})();
