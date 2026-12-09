#!/usr/bin/env node
/**
 * Summarise a browser-evaluation run (runs/browser-eval/<UTC>/) into markdown tables and the demo's results page.
 * Reads only the saved records and the scorer's output; makes no model call.
 * Usage: node scripts/browser-eval/report.cjs <runDir> [--html docs/demo/browser-results.html]
 */
const fs = require('node:fs');
const path = require('node:path');

const dir = path.resolve(process.argv[2]);
const htmlOut = process.argv.includes('--html') ? path.resolve(process.argv[process.argv.indexOf('--html') + 1]) : null;
const ARMS = ['raw', 'summary', 'selected'];
const NAMES = { raw: 'raw query series', summary: 'fixed summary', selected: 'selected evidence' };
const SHORT = (incident) => incident.replace(/-2026-12-05T.*$/, '');

const scenarios = fs
  .readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => {
    const sdir = path.join(dir, d.name);
    const config = JSON.parse(fs.readFileSync(path.join(sdir, 'config.json'), 'utf8'));
    const summary = JSON.parse(fs.readFileSync(path.join(sdir, 'summary.json'), 'utf8'));
    const scorePath = path.join(dir, `${d.name}.score.json`);
    const score = fs.existsSync(scorePath) ? JSON.parse(fs.readFileSync(scorePath, 'utf8')) : null;
    const arms = {};
    for (const row of summary) {
      const s = score?.arms.find((a) => a.arm === row.arm);
      const rec = JSON.parse(fs.readFileSync(path.join(sdir, `arm-${row.arm}.json`), 'utf8'));
      arms[row.arm] = { row, score: s, rec };
    }
    return { name: SHORT(d.name), incident: d.name, config, arms };
  })
  .sort((a, b) => ['error-spike', 'traffic-surge', 'db-slowdown', 'normal'].indexOf(a.name) - ['error-spike', 'traffic-surge', 'db-slowdown', 'normal'].indexOf(b.name));

const fmt = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));
const sec = (ms) => (ms === null || ms === undefined ? '–' : (ms / 1000).toFixed(1));
const pass = (a) => (!a?.score ? 'not scored' : a.score.exclusions.length ? `excluded (${a.score.exclusions.join(', ')})` : a.score.quality.qualityPass ? 'pass' : 'fail');

// Per method, over all scenarios that ran it.
const totals = ARMS.map((arm) => {
  const rows = scenarios.map((s) => s.arms[arm]).filter(Boolean);
  const sum = (f) => rows.reduce((n, a) => n + (f(a) ?? 0), 0);
  return {
    arm,
    scenarios: rows.length,
    passes: rows.filter((a) => a.score && !a.score.exclusions.length && a.score.quality.qualityPass).length,
    scored: rows.filter((a) => a.score && !a.score.exclusions.length).length,
    complete: rows.filter((a) => a.row.complete).length,
    calls: sum((a) => a.row.calls),
    input: sum((a) => a.row.inputTokens),
    output: sum((a) => a.row.outputTokens),
    total: sum((a) => a.row.totalTokens),
    wallMs: sum((a) => a.row.wallMs),
    rejected: sum((a) => a.row.rejected),
    unsupported: sum((a) => a.row.unsupportedNumbers),
    followUps: rows.filter((a) => a.row.followUp !== 'none').length,
    verdictCorrect: rows.filter((a) => a.score?.quality?.verdictCorrect).length,
    endpointMetric: sum((a) => a.score?.quality?.endpointMetricMatches),
    expected: sum((a) => a.score?.quality?.expectedFindings),
    timed: sum((a) => a.score?.quality?.timedMatches),
  };
}).filter((t) => t.scenarios > 0);

const lines = [];
lines.push(`Run: \`${path.relative(process.cwd(), dir)}\``);
const c0 = scenarios[0]?.config;
if (c0) {
  lines.push(`Model \`${c0.model}\` · settings ${JSON.stringify(c0.settings)} · ${c0.adapter} · ${c0.browser.name} ${c0.browser.version}${c0.browser.headless ? ' (headless)' : ''} · Grafana ${c0.grafana} · plugin ${c0.plugin} · panel layout ${c0.panelLayout}`);
}
lines.push('');
lines.push('| Method | Quality pass | Verdict correct | Endpoint+metric found | Timed match (±30 s) | Calls | Follow-ups | Input | Output | **Total tokens** | Inference s (sum) | Rejected findings | Unsupported numbers |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const t of totals) {
  lines.push(`| ${NAMES[t.arm]} | ${t.passes} of ${t.scored} | ${t.verdictCorrect} of ${t.scenarios} | ${t.endpointMetric} of ${t.expected} | ${t.timed} of ${t.expected} | ${t.calls} | ${t.followUps} | ${fmt(t.input)} | ${fmt(t.output)} | **${fmt(t.total)}** | ${sec(t.wallMs)} | ${t.rejected} | ${t.unsupported} |`);
}
lines.push('');
lines.push('| Scenario | Method (order) | Calls | Input | Output | Total | Inference s | Prefill tok/s | Decode tok/s | Follow-up | Verdict | Acc / rej | Quality | Min free memory |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const s of scenarios) {
  s.config.armOrder.forEach((arm, i) => {
    const a = s.arms[arm];
    if (!a) return;
    const r = a.row;
    const p = (r.prefillTokensPerS || []).map((v) => (v ? Math.round(v) : '–')).join(' / ');
    const d = (r.decodeTokensPerS || []).map((v) => (v ? Math.round(v) : '–')).join(' / ');
    const mem = s.config.memory?.[arm]?.minFreePercent;
    lines.push(`| ${s.name} | ${arm} (${i + 1}) | ${r.calls} | ${fmt(r.inputTokens)} | ${fmt(r.outputTokens)} | ${fmt(r.totalTokens)} | ${sec(r.wallMs)} | ${p} | ${d} | ${r.followUp} | ${r.verdictState ?? r.status} | ${r.accepted} / ${r.rejected} | ${pass(a)} | ${mem ?? '–'}% |`);
  });
}
lines.push('');
lines.push('| Scenario | Model load s | From cache | Evidence equals the pinned snapshot | Show on chart |');
lines.push('|---|---|---|---|---|');
for (const s of scenarios) {
  lines.push(`| ${s.name} | ${sec(s.config.modelLoad.loadMs)} | ${s.config.modelLoad.fromCache ? 'yes' : 'no'} | ${s.config.evidenceMatchesPinnedSnapshot ? 'yes' : 'no'} | ${Object.entries(s.config.showOnChart || {}).map(([arm, h]) => `${arm}: ${h ? h.join(', ') : 'no accepted finding'}`).join('; ')} |`);
}
lines.push('');
lines.push('Findings:');
for (const s of scenarios) {
  for (const arm of s.config.armOrder) {
    const a = s.arms[arm];
    for (const f of a?.rec.final?.findings ?? []) {
      lines.push(`- ${s.name} · ${arm} · **${f.status}** · ${f.endpoint} ${f.metric} ${f.from.slice(11, 19)}–${f.to.slice(11, 19)} · "${f.claim.replace(/\s+/g, ' ')}"${f.reason ? ` · ${f.reason}` : ''}`);
    }
    if (a && !(a.rec.final?.findings ?? []).length) {
      lines.push(`- ${s.name} · ${arm} · no findings (verdict ${a.row.verdictState ?? a.row.status})${a.row.error ? ` · ${a.row.error}` : ''}`);
    }
  }
}
const md = lines.join('\n');
console.log(md);
fs.writeFileSync(path.join(dir, 'report.md'), md + '\n');

if (htmlOut) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const methodRows = totals
    .map((t) => `<tr${t.arm === 'selected' ? ' class="sel"' : ''}><td>${NAMES[t.arm]}</td><td class="big">${t.passes} of ${t.scored}</td><td>${t.endpointMetric} of ${t.expected}</td><td>${t.timed} of ${t.expected}</td><td>${t.calls}</td><td class="big">${fmt(t.total)}</td><td>${sec(t.wallMs)} s</td><td>${t.rejected}</td></tr>`)
    .join('\n');
  const scenarioRows = scenarios
    .map((s) => `<tr><td>${esc(s.name)}</td>${ARMS.map((arm) => { const a = s.arms[arm]; return a ? `<td>${fmt(a.row.totalTokens)} · ${sec(a.row.wallMs)} s · <span class="${pass(a) === 'pass' ? 'pass' : 'fail'}">${esc(pass(a))}</span></td>` : '<td>–</td>'; }).join('')}</tr>`)
    .join('\n');
  const loads = scenarios.map((s) => sec(s.config.modelLoad.loadMs)).join(', ');
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Incident Lens · browser model evaluation</title>
<style>
:root { color-scheme: dark; } body { margin: 0; background: #111217; color: #d8d9da; font: 16px/1.45 Inter, -apple-system, Helvetica, Arial, sans-serif; }
main { max-width: 1180px; margin: 0 auto; padding: 30px 40px; } .tag { display: inline-block; padding: 3px 10px; border-radius: 3px; background: #1f60c4; color: #fff; font-size: 13px; font-weight: 600; }
.tag.grey { background: #3a3f46; } h1 { font-size: 26px; margin: 12px 0 4px; color: #fff; font-weight: 600; } h2 { font-size: 18px; color: #fff; margin: 26px 0 6px; font-weight: 600; }
.sub { color: #9fa7b3; margin: 0 0 16px; } table { width: 100%; border-collapse: collapse; margin: 6px 0 16px; font-variant-numeric: tabular-nums; }
th, td { padding: 8px 10px; border-bottom: 1px solid #2c3235; text-align: right; } th:first-child, td:first-child { text-align: left; } th { color: #9fa7b3; font-weight: 500; font-size: 14px; }
tr.sel td { background: #182b1d; color: #fff; } .big { font-size: 20px; font-weight: 600; } .pass { color: #73bf69; font-weight: 600; } .fail { color: #f2495c; font-weight: 600; } .small { color: #9fa7b3; font-size: 13px; }
</style></head><body><main>
<span class="tag">MEASURED IN THE GRAFANA BROWSER PATH · separate experiment</span>
<h1>Browser model: raw vs summary vs selected evidence</h1>
<p class="sub">${esc(c0.model)} on WebGPU (${esc(c0.adapter)}), temperature 0, same prompt, schema and scorer for every method. Runtime token counts (Qwen tokenizer). Inference time includes follow-ups; model load (${loads} s, from cache) is not included.</p>
<table><tr><th>Method</th><th>Quality pass</th><th>Endpoint+metric</th><th>Timed (±30 s)</th><th>Calls</th><th>Total tokens</th><th>Inference</th><th>Rejected</th></tr>
${methodRows}</table>
<table><tr><th>Scenario</th><th>raw</th><th>summary</th><th>selected</th></tr>${scenarioRows}</table>
<p class="small">One run per scenario and method on a 16 GB Apple M4. A 3B model is far weaker than the Claude model below; quality and tokens are not comparable across the two experiments (different models and tokenizers).</p>
<h2 id="claude"><span class="tag grey">EARLIER EXPERIMENT · Claude Code benchmark (claude -p, Opus 5.5), unchanged</span></h2>
<table><tr><th>Method</th><th>Quality pass</th><th>Total tokens</th></tr>
<tr><td>raw query series</td><td>3 of 4</td><td>50,395</td></tr><tr><td>fixed summary</td><td>2 of 4</td><td>44,109</td></tr><tr class="sel"><td>selected evidence</td><td>3 of 4</td><td>17,469</td></tr></table>
<p class="small">Details: README.md, docs/RESULTS.md (Claude Code) and docs/RESULTS-BROWSER.md (browser model).</p>
</main></body></html>
`;
  fs.writeFileSync(htmlOut, html);
  console.error(`wrote ${htmlOut}`);
}
