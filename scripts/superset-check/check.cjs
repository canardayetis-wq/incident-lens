// Can Arda Yetiş
// End-to-end check of the Incident Lens chart in Superset (../../superset). Needs the stack with
// the "superset" profile and the sample traffic running. Signs in with the local development login,
// makes GET /api/tasks fail half the time for 40 s (so two endpoints have failures), opens the
// dashboard, compares the chart with the SQLite table, cross-filters, opens the chart editor and
// narrows the window. It saves nothing in Superset and restores the proxy's fault rules.
// Needs Google Chrome, Node, and `npm ci` in ../../plugin (for playwright-core).
//   node scripts/superset-check/check.cjs [outDir]
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const { chromium } = require(path.join(root, 'plugin/node_modules/playwright-core'));

const SUPERSET = 'http://localhost:8088';
const ADMIN = 'http://localhost:9091';
const USER = process.env.SUPERSET_USER ?? 'admin';
const PASSWORD = process.env.SUPERSET_ADMIN_PASSWORD ?? 'admin';
const out = process.argv[2] ?? path.join(root, 'docs/screenshots');
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(ok ? 'ok  ' : 'FAIL', name, detail ?? '');
};

// The same rule as the chart (30 s buckets, > 5 %, at least 5 requests), computed in SQL from the
// loader's table over the same window as the chart's query (its from_dttm and to_dttm, in ms), so the
// chart's text can be compared with the data. A window of its own would move between the two queries.
const EXPECTED_SQL = `
import json, sqlite3, sys
con = sqlite3.connect('/app/superset_home/data/tasks.db')
start, end = float(sys.argv[1]) / 1000, float(sys.argv[2]) / 1000
rows = con.execute("""
  SELECT endpoint, CAST(time_ms / 30000 AS INTEGER) * 30000 AS b, COUNT(*), SUM(is_error)
  FROM requests WHERE time_ms >= ? AND time_ms < ? GROUP BY endpoint, b ORDER BY endpoint, b""",
  (int(start * 1000), int(end * 1000))).fetchall()
incidents, open_ = [], {}
for ep, b, n, e in rows:
    breach = n >= 5 and e / n > 0.05
    cur = open_.get(ep)
    if breach and cur and cur['end'] == b:
        cur['end'] = b + 30000; cur['n'] += n; cur['e'] += e
    elif breach:
        cur = {'endpoint': ep, 'start': b, 'end': b + 30000, 'n': n, 'e': e}; incidents.append(cur); open_[ep] = cur
    else:
        open_.pop(ep, None)
total = con.execute("SELECT COUNT(*) FROM requests WHERE time_ms >= ? AND time_ms < ?", (int(start * 1000), int(end * 1000))).fetchone()[0]
print(json.dumps({'incidents': incidents, 'requests': total}))
`;

const clock = (ms) => new Date(ms).toISOString().slice(11, 19);
const duration = (ms) => (ms < 60_000 ? `${ms / 1000} s` : ms % 60_000 ? `${Math.floor(ms / 60_000)} min ${(ms % 60_000) / 1000} s` : `${ms / 60_000} min`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rules = async () => (await (await fetch(`${ADMIN}/__chaos`)).json()).rules;
const putRules = (list) =>
  fetch(`${ADMIN}/__chaos`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: list }) });
const withTtl = (list) =>
  list
    .filter((r) => !r.expiresAt || r.expiresAt > Date.now() + 100)
    .map(({ expiresAt, ...r }) => ({ ...r, ...(expiresAt ? { ttlSec: (expiresAt - Date.now()) / 1000 } : {}) }));

/** GET /api/tasks answers 500 half the time for `sec` seconds. The sample traffic replaces all rules
 *  when its own fault starts, so the rule is put back every 5 s; the earlier rules are restored. */
async function secondFailingEndpoint(sec) {
  const before = await rules();
  const mine = { method: 'GET', route: '/api/tasks', status: 500, probability: 0.5 };
  const end = Date.now() + sec * 1000;
  while (Date.now() < end) {
    const now = await rules();
    if (!now.some((r) => r.method === 'GET' && r.route === '/api/tasks')) {
      await putRules([...withTtl(now), { ...mine, ttlSec: (end - Date.now()) / 1000 }]);
    }
    await sleep(5000);
  }
  const hadGet = before.some((r) => r.method === 'GET' && r.route === '/api/tasks');
  const left = (await rules()).filter((r) => !(r.method === 'GET' && r.route === '/api/tasks'));
  // An earlier GET /api/tasks rule comes back as it was; otherwise the rules active now, minus ours.
  await putRules(withTtl(hadGet ? before : left));
}

(async () => {
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1300 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const shot = (name) => page.screenshot({ path: path.join(out, name) });
  const chart = page.locator('[data-test="incident-lens-chart"]');
  // The latest query result of each chart, by chart id (ECharts draws its legend on a canvas, so the
  // bar chart's series are read from its data, not from the page text).
  const chartData = new Map();
  page.on('response', async (res) => {
    if (!res.url().includes('/api/v1/chart/data') || res.request().method() !== 'POST') return;
    try {
      const id = res.request().postDataJSON()?.form_data?.slice_id;
      if (id) chartData.set(id, await res.json());
    } catch {
      // not JSON
    }
  });

  try {
    console.log('making GET /api/tasks fail half the time for 40 s …');
    await secondFailingEndpoint(40);
    await sleep(12_000); // the loader copies every 5 s
    check('fault rules restored', !(await rules()).some((r) => r.method === 'GET' && r.route === '/api/tasks' && r.probability === 0.5));

    await page.goto(`${SUPERSET}/login/`);
    await page.locator('input[name="username"], #username').first().fill(USER);
    await page.locator('input[name="password"], #password').first().fill(PASSWORD);
    await page.locator('button[type="submit"], input[type="submit"]').first().click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
    check('signed in', true);

    await page.goto(`${SUPERSET}/superset/dashboard/incident-lens/`);
    await chart.waitFor({ timeout: 90_000 });
    await page.waitForFunction(
      () => /Requests \(grey\)|No requests|No incident/.test(document.querySelector('[data-test="incident-lens-chart"]')?.textContent ?? ''),
      null,
      { timeout: 90_000 },
    );
    await page.waitForTimeout(4000); // the bar chart and the table load alongside
    const text = await chart.innerText();
    check('chart shows the student name', text.includes('Developed by Can Arda Yetiş'));
    check('chart shows the rule', /Error ratio above 5\.0% in 30 s buckets with at least 5 requests/.test(text));

    const lensId = await chartId(page, 'Incident Lens · error ratio incidents');
    const { from_dttm: from, to_dttm: to } = chartData.get(lensId)?.result?.[0] ?? {};
    check('the chart reports its query window', from && to, from && to ? `${clock(from)}–${clock(to)} UTC` : 'missing');
    const expected = JSON.parse(
      execFileSync('docker', ['compose', 'exec', '-T', 'superset', 'python', '-c', EXPECTED_SQL, String(from), String(to)], {
        cwd: path.join(root, 'stack'),
      }).toString(),
    );
    const done = expected.incidents.filter((i) => i.end <= Date.now() - 60_000); // not still growing
    check('the table has requests in the chart\'s window', expected.requests > 0, `${expected.requests} requests`);
    // The chart lists the six newest incidents; the earlier ones are only counted.
    const listedStarts = expected.incidents.map((i) => i.start).sort((a, b) => b - a).slice(0, 6);
    const earlier = Number(text.match(/(\d+) earlier incident/)?.[1] ?? 0);
    check(
      'incidents beyond the six newest are counted, not listed',
      earlier === Math.max(0, expected.incidents.length - 6),
      `${earlier} counted, ${expected.incidents.length} in SQL`,
    );
    const shownStarts = [...text.matchAll(/· (\d\d:\d\d:\d\d)–\d\d:\d\d:\d\d UTC \(/g)].map((m) => m[1]);
    check(
      'the chart lists the newest incidents first',
      shownStarts.join() === listedStarts.map(clock).join(),
      shownStarts.join(' '),
    );
    for (const i of done.filter((i) => i.start >= Math.min(...listedStarts))) {
      const line = `${clock(i.start)}–${clock(i.end)} UTC`;
      check(
        `incident ${i.endpoint} ${line} matches the SQL`,
        text.includes(`${i.endpoint} · ${line} (`) && text.includes(`${line} (${duration(i.end - i.start)}): ${i.e} of ${i.n} requests failed`),
        `SQL ${i.e} of ${i.n}; chart: ${text.split('\n').find((l) => l.includes(clock(i.start) + '–')) ?? 'no line'}`,
      );
    }
    check('at least one finished incident to compare', done.length > 0, `${done.length} incident(s)`);
    await shot('superset-dashboard.png');

    // Cross-filter: both failing endpoints first; after a click only the clicked one, in the table
    // of failed requests and in the bar chart's legend; after a second click both again.
    const holder = (title) => page.locator('.dashboard-component-chart-holder').filter({ hasText: title });
    const tableEndpoints = async () =>
      new Set((await holder('Latest failed requests').locator('tbody tr').allInnerTexts()).map((r) => r.match(/(GET|POST) \/[^\s]*/)?.[0]));
    const barId = await chartId(page, 'Failed requests per 30 s by endpoint');
    const barSeries = () => (chartData.get(barId)?.result?.[0]?.colnames ?? []).filter((c) => / \//.test(c));
    const legend = async () => barSeries().includes('GET /api/tasks');
    const both = (set) => set.has('POST /api/tasks') && set.has('GET /api/tasks');
    const initial = await tableEndpoints();
    check('before filtering, the failed requests include both endpoints', both(initial), [...initial].join(', '));
    check('before filtering, the bar chart includes GET /api/tasks', await legend());
    await chart.locator('td', { hasText: 'POST /api/tasks' }).first().click();
    await page.waitForTimeout(6000);
    const filtered = await tableEndpoints();
    check('clicking POST /api/tasks filters the table to it', filtered.size === 1 && filtered.has('POST /api/tasks'), [...filtered].join(', '));
    check('and the bar chart', !(await legend()) && barSeries().includes('POST /api/tasks'), barSeries().join(', '));
    check('the clicked row is marked', (await chart.locator('tr.il-selected').count()) === 1);
    await shot('superset-cross-filter.png');
    await chart.locator('td', { hasText: 'POST /api/tasks' }).first().click(); // clear it again
    await page.waitForTimeout(6000);
    check('clicking again clears the filter', (await chart.locator('tr.il-selected').count()) === 0 && both(await tableEndpoints()) && (await legend()));

    // Narrow window: the chart switches to its compact layout.
    await page.setViewportSize({ width: 600, height: 1300 });
    await page.waitForTimeout(4000);
    const box = await chart.boundingBox();
    const compact = !(await chart.innerText()).includes('Requests (grey) and errors (red)');
    check('compact layout below 560 px', box && box.width < 560 && compact, `chart ${Math.round(box?.width)} px`);
    const overflow = await chart.evaluate((el) => el.scrollWidth - el.clientWidth);
    check('no horizontal overflow in compact layout', overflow <= 1, `${overflow} px`);
    await shot('superset-compact.png');
    await page.setViewportSize({ width: 1440, height: 1300 });

    // Chart editor: the plugin's controls in Explore.
    const id = await chartId(page, 'Incident Lens · error ratio incidents');
    await page.goto(`${SUPERSET}/explore/?slice_id=${id}`);
    await chart.waitFor({ timeout: 90_000 });
    await page.waitForTimeout(3000);
    const data = await page.locator('body').innerText();
    for (const label of ['X-axis', 'Time Grain', 'Endpoint', 'Requests', 'Errors']) {
      check(`Explore, Data tab: control "${label}"`, data.includes(label));
    }
    check('Explore draws 30 s buckets', (await chart.innerText()).includes('in 30 s buckets'));
    check('Explore names the chart type', data.includes('Incident Lens'));
    await shot('superset-explore.png');
    // Superset puts a section whose controls all redraw without a query on the Customize tab.
    await page.getByRole('tab', { name: 'Customize' }).click();
    await page.waitForTimeout(1500);
    const custom = await page.locator('body').innerText();
    for (const label of ['Incident rule', 'Error ratio threshold', 'Minimum requests per bucket']) {
      check(`Explore, Customize tab: "${label}"`, custom.includes(label));
    }
    await shot('superset-explore-rule.png');

    check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  } catch (e) {
    check('run', false, e.message);
    await shot('superset-check-failure.png').catch(() => {});
  } finally {
    await browser.close();
    const failed = results.filter((r) => !r.ok).length;
    writeFileSync(
      path.join(out, 'superset-check.json'),
      JSON.stringify({ at: new Date().toISOString(), passed: results.length - failed, failed, results }, null, 2),
    );
    console.log(`${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
  }
})();

/** A chart's id by its name, through Superset's API with the signed-in session. */
async function chartId(page, name) {
  const q = encodeURIComponent(JSON.stringify({ filters: [{ col: 'slice_name', opr: 'eq', value: name }] }));
  const res = await page.request.get(`${SUPERSET}/api/v1/chart/?q=${q}`);
  const json = await res.json();
  if (!json.result?.length) throw new Error(`chart "${name}" not found`);
  return json.result[0].id;
}
