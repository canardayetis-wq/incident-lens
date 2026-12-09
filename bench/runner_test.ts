// Can Arda Yetiş
// Benchmark runner tests against a stub CLI (testdata/stub-claude.ts). No model is called.
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { SYSTEM_PROMPT, userMessage } from "../ai-proxy/schema.ts";
import { ANSWER_JSON_SCHEMA, buildArgs, childEnv, cliCall, type CliConfig, ISOLATION_ARGS, modelCheck, preflight } from "./claude.ts";
import { armDocs, armRecordName, ARMS, replayRun, runBenchmark } from "./runner.ts";
import { main } from "./run.ts";
import { framesFromResponse, type GrafanaResponse, sha256, type Snapshot, takeSnapshot, windowForRun } from "./snapshot.ts";
import { investigate, validateAnswer } from "../plugin/src/evidence/index.ts";

const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname);
const STUB = ["deno", "run", "-A", "--quiet", "--config", `${HERE}deno.json`, `${HERE}testdata/stub-claude.ts`];

// A 6-minute window at a 15 s step with an error spike on POST /api/tasks, 13:15:00–13:17:00 UTC.
const FROM = Date.UTC(2026, 11, 5, 13, 13, 0);
const TO = Date.UTC(2026, 11, 5, 13, 19, 0);
const STEP = 15_000;
const ONSET = Date.UTC(2026, 11, 5, 13, 15, 0);
const END = Date.UTC(2026, 11, 5, 13, 17, 0);
const TIMES = Array.from({ length: (TO - FROM) / STEP + 1 }, (_, i) => FROM + i * STEP);
const ENDPOINTS: Array<[string, string, number, number]> = [
  // method, route, req/s, p95 s
  ["POST", "/api/tasks", 2, 0.08],
  ["GET", "/api/tasks", 2, 0.05],
  ["GET", "/api/tasks/{id}", 1, 0.04],
];

function response(): GrafanaResponse {
  const value = (refId: string, method: string, rate: number, p95: number, t: number) => {
    const fault = !refId.endsWith("_prev") && method === "POST" && t >= ONSET && t <= END;
    if (refId.startsWith("req")) return rate;
    if (refId.startsWith("err")) return fault ? rate * 0.33 : 0;
    return p95;
  };
  const results: GrafanaResponse["results"] = {};
  for (const refId of ["req", "err", "p95", "req_prev", "err_prev", "p95_prev"]) {
    results[refId] = {
      status: 200,
      frames: ENDPOINTS.map(([method, route, rate, p95]) => ({
        schema: {
          refId,
          meta: { executedQueryString: "Expr: ...\nStep: 15s" },
          fields: [
            { name: "Time", type: "time", config: { interval: STEP } },
            { name: "Value", type: "number", config: {}, labels: { method, route } },
          ],
        },
        data: { values: [TIMES, TIMES.map((t) => value(refId, method, rate, p95, t))] },
      })),
    };
  }
  return { results };
}

function snapshot(): { snapshot: Snapshot; text: string } {
  const s: Snapshot = {
    version: 1,
    incident: "test-error-spike",
    runRecord: null,
    from: FROM,
    to: TO,
    requestIntervalMs: STEP,
    maxDataPoints: 800,
    panelOptions: { endpoint: "POST /api/tasks", errorRatioThreshold: 0.05, p95ThresholdMs: 500, trafficChangeThreshold: 1, minPoints: 4 },
    queries: [],
    response: response(),
    responseSha256: "test",
    grafanaVersion: null,
    pluginVersion: null,
    takenAt: "2026-12-05T00:00:00Z",
  };
  return { snapshot: s, text: JSON.stringify(s) };
}

interface LogLine {
  argv: string[];
  cwd: string;
  cwdEntries: string[];
  envKeys: string[];
  stdin: string;
}

/** A scenario for the stub; returns the CLI command and a reader for what the stub received. */
async function stub(responses: unknown[], extra: Record<string, unknown> = {}) {
  const dir = await Deno.makeTempDir({ prefix: "bench-test-" });
  const scenario = `${dir}/scenario.json`;
  await Deno.writeTextFile(scenario, JSON.stringify({ log: `${dir}/log.jsonl`, state: `${dir}/state`, responses, ...extra }));
  const log = async (): Promise<LogLine[]> => {
    try {
      return (await Deno.readTextFile(`${dir}/log.jsonl`)).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { cli: [...STUB, scenario], log, dir };
}

/** The parent environment holds variables that must never reach the CLI. */
const PARENT_ENV: Record<string, string> = {
  ...Deno.env.toObject(),
  ANTHROPIC_BASE_URL: "https://example.invalid",
  CLAUDECODE: "1",
  CLAUDE_CODE_ENTRYPOINT: "test",
  OTHER_SECRET: "x",
};
delete PARENT_ENV.ANTHROPIC_API_KEY;
delete PARENT_ENV.ANTHROPIC_AUTH_TOKEN;

const config = (cli: string[], over: Partial<CliConfig> = {}): CliConfig => ({ cli, model: "claude-opus-5-5", effort: "medium", timeoutMs: 60_000, ...over });

Deno.test("frames from a Grafana response keep refId, labels and the frame step", () => {
  const frames = framesFromResponse(response());
  assertEquals(frames.length, 18);
  assertEquals(frames[0].refId, "req");
  assertEquals(frames[0].fields[1].labels, { method: "POST", route: "/api/tasks" });
  assertEquals(frames[0].fields[0].config.interval, STEP);
  assertEquals(frames[0].length, TIMES.length);
});

Deno.test("a query error in the response stops the snapshot", () => {
  let threw = false;
  try {
    framesFromResponse({ results: { req: { error: "bad query" } } });
  } catch (e) {
    threw = (e as Error).message.includes("bad query");
  }
  assert(threw);
});

Deno.test("the three arms are built with the panel's own logic from one snapshot", async () => {
  const { prepared, docs } = await armDocs(snapshot().snapshot);
  assertEquals(prepared.step, { ms: STEP, source: "frame" });
  assertEquals(docs.map((d) => d.arm), ARMS);
  const by = Object.fromEntries(docs.map((d) => [d.arm, d]));
  assert(by.selected.chars < by.raw.chars, "selected evidence is smaller than raw");
  assert(by.raw.doc.text.includes("POST /api/tasks"));
  assert(by.selected.doc.text.includes("BREACH"));
});

Deno.test("every call uses identical flags; the prompt goes to stdin; system prompt and schema are fixed", () => {
  const a = buildArgs({ model: "claude-opus-5-5", effort: "medium" });
  assertEquals(a.slice(0, 7), ["-p", "--output-format", "json", "--model", "claude-opus-5-5", "--effort", "medium"]);
  assertEquals(a[a.indexOf("--system-prompt") + 1], SYSTEM_PROMPT);
  assertEquals(a[a.indexOf("--json-schema") + 1], ANSWER_JSON_SCHEMA);
  assertEquals(a.slice(-ISOLATION_ARGS.length), [...ISOLATION_ARGS]);
  for (const forbidden of ["--bare", "--fallback-model", "--continue", "--resume", "--dangerously-skip-permissions"]) {
    assert(!a.includes(forbidden), forbidden);
  }
  const schema = JSON.parse(ANSWER_JSON_SCHEMA);
  assertEquals(schema.type, "object");
  assertEquals([...schema.required].sort(), ["findings", "follow_up", "verdict"]);
});

Deno.test("the child environment carries no API key, Claude Code session or other variable", () => {
  const env = childEnv({ ...PARENT_ENV, ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t" });
  assertEquals(Object.keys(env).filter((k) => k.startsWith("ANTHROPIC") || k.startsWith("CLAUDE") || k === "OTHER_SECRET"), []);
  assertEquals(env.HOME, PARENT_ENV.HOME);
  assertEquals(env.PATH, PARENT_ENV.PATH);
});

Deno.test("model check: the requested model and its dated or bracketed forms match; another model does not", () => {
  assertEquals(modelCheck("claude-opus-5-5", { "claude-opus-5-5": {} }).matches, true);
  assertEquals(modelCheck("claude-opus-5-5", { "claude-opus-5-5[1m]": {} }).matches, true);
  assertEquals(modelCheck("claude-opus-5-5", { "claude-opus-5-5": {}, "claude-haiku-5-5": {} }).matches, false);
  assertEquals(modelCheck("claude-opus-5-5", {}).matches, null);
});

Deno.test("full run on the stub: three arms, fresh empty directories, identical flags, usage and files recorded", async () => {
  const s = await stub(
    Array(6).fill({ kind: "mock", usage: { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 3000, cache_read_input_tokens: 500 } }),
  );
  const outDir = `${s.dir}/out`;
  const { snapshot: snap, text } = snapshot();
  const res = await runBenchmark({
    snapshot: snap,
    snapshotText: text,
    config: config(s.cli),
    outDir,
    cliVersion: "stub",
    subscriptionType: "pro",
    env: PARENT_ENV,
  });
  const log = await s.log();
  const calls = res.rows.reduce((n, r) => n + r.calls, 0);
  assertEquals(log.length, calls);
  assertEquals(res.attempts.length, calls);
  // Fresh, empty, distinct directory per call, removed afterwards.
  assertEquals(new Set(log.map((l) => l.cwd)).size, calls);
  for (const l of log) {
    assertEquals(l.cwdEntries, []);
    assertEquals(l.envKeys.filter((k) => k.startsWith("ANTHROPIC") || k.startsWith("CLAUDE") || k === "OTHER_SECRET"), []);
    assertEquals(l.argv, log[0].argv, "identical flags for every call and arm");
    assert(await Deno.stat(l.cwd).then(() => false, () => true), "temp dir removed");
  }
  assertEquals(log[0].argv, buildArgs({ model: "claude-opus-5-5", effort: "medium" }));
  // The first prompt of each arm is the ai-proxy's user message for that arm's evidence.
  const { docs } = await armDocs(snap);
  const firsts = log.filter((l) => !l.stdin.includes("Your first answer:"));
  assertEquals(firsts.map((l) => l.stdin), docs.map((d) => userMessage({ mode: "live", arm: d.arm, evidence: d.doc.text })));
  for (const r of res.rows) {
    assertEquals(r.status, "complete");
    assert(r.complete);
    assertEquals(r.inputTokens, 1000 * r.calls);
    assertEquals(r.cacheCreationTokens, 3000 * r.calls);
    assertEquals(r.cacheReadTokens, 500 * r.calls);
    assertEquals(r.outputTokens, 200 * r.calls);
    assertEquals(r.totalTokens, 4700 * r.calls);
    assertEquals(r.models, ["claude-opus-5-5"]);
    assertEquals(r.modelMatches, true);
    // The stub's mock answer reads only BREACH lines, which the raw arm does not mark.
    if (r.arm !== "raw") {
      assertEquals(r.verdict, "incident");
      assert(r.accepted >= 1, `${r.arm} has an accepted finding`);
    }
  }
  // The selected arm exercises the follow-up path.
  const sel = res.rows.find((r) => r.arm === "selected")!;
  assertEquals(sel.followUp, "accepted");
  assertEquals(sel.calls, 2);
  const followUps = log.filter((l) => l.stdin.includes("Your first answer:"));
  assert(followUps.length >= 1 && followUps.every((l) => l.stdin.endsWith("Give your final answer.")));
  for (const f of ["config.json", "summary.json", "summary.md", "attempts.json", ...ARMS.flatMap((a) => [`arm-${a}.json`, `${a}.evidence.txt`])]) {
    await Deno.stat(`${outDir}/${f}`);
  }
  const cfg = JSON.parse(await Deno.readTextFile(`${outDir}/config.json`));
  assertEquals(cfg.armOrder, ARMS);
  assert(!JSON.stringify(cfg).includes(SYSTEM_PROMPT.slice(0, 40)), "config stores the system prompt by hash only");
  assertEquals(cfg.subscriptionType, "pro");
  const md = await Deno.readTextFile(`${outDir}/summary.md`);
  assert(md.includes("notional") && md.includes("| selected | complete | yes | 2 |"));
  await Deno.remove(s.dir, { recursive: true });
});

async function oneArm(responses: unknown[], over: Partial<CliConfig> = {}) {
  const s = await stub(responses);
  const { docs, prepared } = await armDocs(snapshot().snapshot, ["selected"]);
  const attempts: Parameters<typeof cliCall>[2] = [];
  const inv = await investigate(docs[0].doc, prepared.grouped, "live", cliCall(config(s.cli, over), "selected", attempts, PARENT_ENV));
  await Deno.remove(s.dir, { recursive: true });
  return { inv, attempts };
}

Deno.test("a failed follow-up keeps the first answer and counts both calls' usage", async () => {
  const { inv, attempts } = await oneArm([{ kind: "mock" }, { kind: "error", usage: { input_tokens: 900, output_tokens: 0 } }]);
  assertEquals(inv.status, "follow_up_failed");
  assertEquals(inv.calls.length, 2);
  assert(inv.final && inv.final.accepted >= 1);
  assertEquals(inv.calls[1].providerCalled, true);
  assertEquals(inv.totals.unresolvedCalls, 0);
  assertEquals(inv.totals.input, 1200 + 4000 + 900);
  assertEquals(inv.totals.complete, false);
  assert(attempts[1].error?.includes("error_during_execution"));
});

Deno.test("output that is not JSON leaves the call unresolved and the run incomplete", async () => {
  const { inv, attempts } = await oneArm([{ kind: "garbage" }]);
  assertEquals(inv.status, "failed");
  assertEquals(inv.totals.unresolvedCalls, 1);
  assertEquals(inv.totals.complete, false);
  assertEquals(attempts[0].exitCode, 1);
  assertEquals(attempts[0].usage, null);
});

Deno.test("an answer outside the schema fails with its usage counted", async () => {
  const { inv } = await oneArm([{ kind: "invalid" }]);
  assertEquals(inv.status, "failed");
  assertEquals(inv.calls[0].providerCalled, true);
  assertEquals(inv.totals.unresolvedCalls, 0);
  assertEquals(inv.totals.output, 300);
});

Deno.test("an answer in the result text is accepted when structured_output is absent", async () => {
  const { inv } = await oneArm([{ kind: "mock", asText: true }, { kind: "mock", asText: true }]);
  assertEquals(inv.status, "complete");
});

Deno.test("a different model is recorded and flagged as a fallback", async () => {
  const { inv, attempts } = await oneArm([{ kind: "mock", models: ["claude-sonnet-5-5"] }, { kind: "mock", models: ["claude-sonnet-5-5"] }]);
  assertEquals(attempts[0].modelMatches, false);
  assertEquals(inv.totals.fallbackRan, true);
  assertEquals(inv.calls[0].result?.model, "claude-sonnet-5-5");
});

Deno.test("a call that runs past the timeout is stopped and left unresolved", async () => {
  const { inv, attempts } = await oneArm([{ kind: "sleep", sleepMs: 20_000 }], { timeoutMs: 1500 });
  assertEquals(inv.status, "failed");
  assert(attempts[0].timedOut);
  assert(attempts[0].wallMs < 10_000);
  assertEquals(inv.totals.unresolvedCalls, 1);
});

Deno.test("preflight accepts a claude.ai sign-in and refuses API keys and other sign-ins", async () => {
  const ok = await stub([]);
  const p = await preflight(config(ok.cli), PARENT_ENV);
  assertEquals(p.ok, true);
  assertEquals(p.subscriptionType, "pro");
  assertEquals((await preflight(config(ok.cli), { ...PARENT_ENV, ANTHROPIC_API_KEY: "k" })).ok, false);
  const console = await stub([], { auth: { loggedIn: true, authMethod: "console", apiProvider: "firstParty" } });
  const pc = await preflight(config(console.cli), PARENT_ENV);
  assertEquals(pc.ok, false);
  assert(pc.problems.some((x) => x.includes("expected claude.ai")));
  const out = await stub([], { auth: { loggedIn: false } });
  assertEquals((await preflight(config(out.cli), PARENT_ENV)).ok, false);
  for (const d of [ok.dir, console.dir, out.dir]) await Deno.remove(d, { recursive: true });
});

Deno.test("`plan` and `run` without --live make no CLI call; a failed preflight stops `run`", async () => {
  const s = await stub([{ kind: "mock" }]);
  const { text } = snapshot();
  await Deno.writeTextFile(`${s.dir}/snapshot.json`, text);
  const lines: string[] = [];
  const deps = { cli: s.cli, env: PARENT_ENV, log: (l: string) => lines.push(l), outRoot: `${s.dir}/` };
  assertEquals(await main(["plan", "--snapshot", `${s.dir}/snapshot.json`], deps), 0);
  await Deno.stat(`${s.dir}/runs/bench/test-error-spike/plan.json`);
  assertEquals(await main(["run", "--snapshot", `${s.dir}/snapshot.json`], deps), 2);
  assertEquals(await main(["run", "--snapshot", `${s.dir}/snapshot.json`, "--live"], { ...deps, env: { ...PARENT_ENV, ANTHROPIC_API_KEY: "k" } }), 3);
  assertEquals((await s.log()).length, 0, "no model call was attempted");
  assert(lines.some((l) => l.startsWith("refusing")));
  assert(lines.some((l) => l.startsWith("preflight failed")));
  await Deno.remove(s.dir, { recursive: true });
});

Deno.test("the incident window comes from the run record: 2 min before the onset minute, 6 min long", async () => {
  const rec = JSON.parse(await Deno.readTextFile(`${ROOT}runs/post-failure-2026-12-05T13-12-01-641Z.json`));
  const w = windowForRun(rec);
  assertEquals(new Date(w.from).toISOString(), "2026-12-05T13:13:00.000Z");
  assertEquals(new Date(w.to).toISOString(), "2026-12-05T13:19:00.000Z");
});

Deno.test("takeSnapshot sends the panel's six queries at a 15 s interval and stores the response", async () => {
  const dashboard = JSON.parse(await Deno.readTextFile(`${ROOT}stack/grafana/dashboards/incident-lens.json`));
  let body: { queries: Array<{ refId: string; intervalMs: number }> } | null = null;
  const fakeFetch = ((url: string, init?: RequestInit) => {
    if (String(url).endsWith("/api/ds/query")) {
      body = JSON.parse(String(init?.body));
      return Promise.resolve(new Response(JSON.stringify(response())));
    }
    return Promise.resolve(new Response(JSON.stringify({ version: "13.2.4" })));
  }) as typeof fetch;
  const snap = await takeSnapshot({
    grafanaUrl: "http://g",
    dashboard,
    incident: "x",
    runRecord: null,
    from: FROM,
    to: TO,
    pluginVersion: "1.2.1",
    fetchFn: fakeFetch,
  });
  assertEquals(body!.queries.map((q) => q.refId).sort(), ["err", "err_prev", "p95", "p95_prev", "req", "req_prev"]);
  assert(body!.queries.every((q) => q.intervalMs === STEP));
  assertEquals(snap.grafanaVersion, "13.2.4");
  assertEquals(snap.panelOptions.endpoint, "POST /api/tasks");
  assertNotEquals(snap.responseSha256, "");
});

Deno.test("`plan` warns when the previous window cannot serve as a baseline", async () => {
  const s = await stub([]);
  const { snapshot: snap } = snapshot();
  // An idle previous window: the *_prev series are all zero.
  for (const [refId, r] of Object.entries(snap.response.results)) {
    if (refId.endsWith("_prev")) {
      for (const f of r.frames ?? []) f.data!.values[1] = f.data!.values[1].map(() => 0);
    }
  }
  await Deno.writeTextFile(`${s.dir}/snapshot.json`, JSON.stringify(snap));
  const lines: string[] = [];
  const deps = { cli: s.cli, env: PARENT_ENV, log: (l: string) => lines.push(l), outRoot: `${s.dir}/` };
  assertEquals(await main(["plan", "--snapshot", `${s.dir}/snapshot.json`], deps), 0);
  assert(lines.some((l) => l.startsWith("warning: no usable baseline for") && l.includes("POST /api/tasks")));
  const plan = JSON.parse(await Deno.readTextFile(`${s.dir}/runs/bench/test-error-spike/plan.json`));
  assert(plan.baselineGaps.length >= 1);
  // The healthy snapshot gives no warning.
  const ok: string[] = [];
  await Deno.writeTextFile(`${s.dir}/snapshot.json`, snapshot().text);
  await main(["plan", "--snapshot", `${s.dir}/snapshot.json`], { ...deps, log: (l: string) => ok.push(l) });
  assert(!ok.some((l) => l.startsWith("warning")));
  assertEquals((await s.log()).length, 0);
  await Deno.remove(s.dir, { recursive: true });
});

Deno.test("the summary arm's detailed record and the run-level summary are separate files that both survive", async () => {
  const s = await stub(Array(6).fill({ kind: "mock" }));
  const outDir = `${s.dir}/out`;
  const { snapshot: snap, text } = snapshot();
  const res = await runBenchmark({
    snapshot: snap,
    snapshotText: text,
    config: config(s.cli),
    outDir,
    cliVersion: "stub",
    subscriptionType: "pro",
    env: PARENT_ENV,
  });
  assertEquals(armRecordName("summary"), "arm-summary.json");
  // The summary arm's investigation: an object with its calls and validated answers.
  const arm = JSON.parse(await Deno.readTextFile(`${outDir}/arm-summary.json`));
  assertEquals(arm.arm, "summary");
  assertEquals(arm.status, "complete");
  assert(Array.isArray(arm.calls) && arm.calls.length >= 1 && arm.calls[0].result.answer.verdict);
  assert(arm.final && Array.isArray(arm.final.findings));
  // The run-level report: one row per arm, written after the arm records.
  const rows = JSON.parse(await Deno.readTextFile(`${outDir}/summary.json`));
  assert(Array.isArray(rows));
  assertEquals(rows.map((r: { arm: string }) => r.arm), ARMS);
  assertEquals(rows.find((r: { arm: string }) => r.arm === "summary").calls, arm.calls.length);
  assert((await Deno.readTextFile(`${outDir}/summary.md`)).includes("| summary |"));
  for (const a of ARMS) {
    assertEquals(JSON.parse(await Deno.readTextFile(`${outDir}/arm-${a}.json`)).arm, a);
  }
  assertEquals(res.rows.length, 3);
  await Deno.remove(s.dir, { recursive: true });
});

const PILOT = decodeURIComponent(new URL("../runs/bench/error-spike-2026-12-05T22-28-51-591Z/", import.meta.url).pathname);

Deno.test("replay of the first pilot: raw ratio claim accepted, selected peak claim rejected, summary record lost; no file changed", async () => {
  const runDir = `${PILOT}2026-12-06T04-42-06-576Z`;
  const hashes = async () => {
    const out: Record<string, string> = {};
    for await (const e of Deno.readDir(runDir)) out[e.name] = await sha256(await Deno.readTextFile(`${runDir}/${e.name}`));
    return out;
  };
  const before = await hashes();
  const snap = JSON.parse(await Deno.readTextFile(`${PILOT}snapshot.json`));
  const arms = await replayRun(runDir, snap);
  assertEquals(arms.map((a) => a.arm), ["raw", "summary", "selected"]);
  // Summary and selected text was relabelled after the pilot (whole-window / interval error ratio), so its hash
  // differs; raw sends err/req sample series, which carry no such label. The items the validator reads are unchanged.
  // The summary record was lost, so its items cannot be compared.
  assertEquals(arms.map((a) => [a.evidenceMatches, a.itemsMatch]), [[true, true], [false, null], [false, true]]);

  const raw = arms[0];
  assertEquals(raw.before!.findings[0].reason, "cites E19 (POST /api/tasks traffic), not POST /api/tasks errorRatio");
  assertEquals(raw.after!.verdictState, "incident");
  assertEquals(raw.after!.findings[0].status, "accepted");
  assertEquals(raw.after!.findings[0].support, ["E21"]);
  assertEquals(raw.after!.findings[0].denominator, ["E19"]);
  assertEquals(raw.after!.findings[0].baseline, ["E22"]);

  const summary = arms[1];
  assertEquals(summary.before, null);
  assertEquals(summary.after, null);
  assert(summary.source.includes("overwritten"));

  const selected = arms[2];
  assertEquals(selected.before!.findings[0].reason, "unsupported number(s): 31.9");
  assertEquals(selected.after!.findings[0].reason, "unsupported number(s): 72.3%");

  assertEquals(await hashes(), before);
});

Deno.test("replay reads arm-<arm>.json records written by the fixed runner", async () => {
  const s = await stub(Array(6).fill({ kind: "mock" }));
  const outDir = `${s.dir}/out`;
  const { snapshot: snap, text } = snapshot();
  await runBenchmark({ snapshot: snap, snapshotText: text, config: config(s.cli), outDir, cliVersion: "stub", subscriptionType: "pro", env: PARENT_ENV });
  const arms = await replayRun(outDir, snap);
  for (const a of arms) {
    assertEquals(a.source, `arm-${a.arm}.json`);
    assert(a.evidenceMatches);
    assertEquals(a.itemsMatch, true);
    assertEquals(a.after?.verdictState, a.before?.verdictState);
  }
  await Deno.remove(s.dir, { recursive: true });
});

Deno.test("review recheck on the saved pilot evidence: explicit times decide the range, a threshold is never a peak", async () => {
  const runDir = `${PILOT}2026-12-06T04-42-06-576Z`;
  const snap = JSON.parse(await Deno.readTextFile(`${PILOT}snapshot.json`));
  const { docs } = await armDocs(snap, ["raw", "selected"]);
  const doc = (arm: string) => docs.find((d) => d.arm === arm)!.doc;
  const saved = (arm: string) => JSON.parse(Deno.readTextFileSync(`${runDir}/${arm}.json`)).calls[0].result.answer;
  const check = (arm: string, claim: string, ids?: string[]) => {
    const a = saved(arm);
    const f0 = a.findings[0];
    return validateAnswer({ ...a, findings: [{ ...f0, claim, evidence_ids: ids ?? f0.evidence_ids }] }, doc(arm)).findings[0];
  };
  // The saved selected finding: POST /api/tasks errorRatio 22:38:15–22:40:45 citing E9 (window 0.319) and E11 (detail 0.723).
  assertEquals(saved("selected").findings[0].evidence_ids, ["E9", "E11"]);

  const rejected = [
    ["Error ratio was 31.9% on average during 22:38:15–22:40:45.", "31.9%"],
    ["Error ratio peaked at the 5% threshold during 22:38:15–22:40:45.", "5%"],
  ];
  for (const [claim, bad] of rejected) {
    const r = check("selected", claim);
    assertEquals([r.status, r.unsupportedNumbers], ["rejected", [bad]], claim);
  }
  const accepted: Array<[string, string, string[]?]> = [
    ["selected", "Error ratio was 31.9% over the current window."],
    ["selected", "Error ratio was 31.9% on average from 22:35:00 to 22:41:00."],
    ["selected", "Error ratio was 72.3% between 22:38:15 and 22:40:45."],
    // The selected arm holds no maximum; the raw arm's aligned err/req samples do (2 err/s at 2 req/s).
    ["raw", "Error ratio peaked at 100% between 22:39:00 and 22:40:00, far above the 0.05 threshold.", ["E21", "E19"]],
  ];
  for (const [arm, claim, ids] of accepted) {
    const r = check(arm, claim, ids);
    assertEquals([r.status, r.unsupportedNumbers], ["accepted", []], `${arm}: ${claim} ${r.reason ?? ""}`);
  }
});

Deno.test("review S4-F1 and S4-F2 on the saved selected pilot evidence: signs, units and written ranges", async () => {
  const runDir = `${PILOT}2026-12-06T04-42-06-576Z`;
  const snap = JSON.parse(await Deno.readTextFile(`${PILOT}snapshot.json`));
  const { docs } = await armDocs(snap, ["selected"]);
  const saved = JSON.parse(await Deno.readTextFile(`${runDir}/selected.json`)).calls[0].result.answer;
  // The original finding fields (POST /api/tasks errorRatio 22:38:15–22:40:45, citing E9 and E11); only the claim changes.
  const check = (claim: string) => validateAnswer({ ...saved, findings: [{ ...saved.findings[0], claim }] }, docs[0].doc).findings[0];
  const falseAccepts = [
    ["S4-F1", "Error ratio was -72.3% during 22:38:15–22:40:45.", "-72.3%"],
    ["S4-F1", "Error ratio was 0.723% during 22:38:15–22:40:45.", "0.723%"],
    ["S4-F2", "Error ratio was 72.3% from 22:35:30 to 22:36:00.", "72.3%"],
    ["S4-F2", "Error ratio was 31.9% during 22:38:15–22:40:45 within the window 22:35:00–22:41:00.", "31.9%"],
  ];
  for (const [id, claim, bad] of falseAccepts) {
    const r = check(claim);
    assertEquals([r.status, r.unsupportedNumbers], ["rejected", [bad]], `${id}: ${claim}`);
  }
  const controls = [
    "Error ratio was 72.3% during 22:38:15–22:40:45.",
    "Error ratio was 0.723 during 22:38:15–22:40:45.",
    "Error ratio was 31.9% over the current window.",
    "Error ratio was 31.9% from 22:35:00 to 22:41:00.",
    "Error ratio was 72.3% during 22:38:15–22:40:45 within the window 22:35:00–22:41:00.",
    "Error ratio was 31.9% over 22:35:00–22:41:00 versus 72.3% during 22:38:15–22:40:45.",
  ];
  for (const claim of controls) {
    const r = check(claim);
    assertEquals([r.status, r.unsupportedNumbers], ["accepted", []], `${claim} ${r.reason ?? ""}`);
  }
  // Peaks stay strict: the selected arm holds no maximum for the interval.
  assertEquals(check("Error ratio peaked at 72.3% during 22:38:15–22:40:45.").unsupportedNumbers, ["72.3%"]);
});

Deno.test("review S4-F3 on the saved raw pilot evidence: a peak for a written range uses only aligned pairs inside it", async () => {
  const runDir = `${PILOT}2026-12-06T04-42-06-576Z`;
  const snap = JSON.parse(await Deno.readTextFile(`${PILOT}snapshot.json`));
  const { docs } = await armDocs(snap, ["raw"]);
  const saved = JSON.parse(await Deno.readTextFile(`${runDir}/raw.json`)).calls[0].result.answer;
  // The original raw finding (POST /api/tasks errorRatio 22:38:15–22:40:45); only the claim changes, citing E21 (err/s) and E19 (req/s).
  const check = (claim: string) =>
    validateAnswer({ ...saved, findings: [{ ...saved.findings[0], claim, evidence_ids: ["E21", "E19"] }] }, docs[0].doc).findings[0];
  // Aligned err/req ratios: 22:38:30 58.24%, 22:38:45 91.21%, 22:39:00 100%.
  const r = check("Error ratio peaked at 100% during 22:38:30–22:38:45.");
  assertEquals([r.status, r.unsupportedNumbers], ["rejected", ["100%"]]);
  const controls = [
    "Error ratio peaked at 91.2% during 22:38:30–22:38:45.",
    "Error ratio peaked at 91.21% during 22:38:30–22:38:45.",
    "Error ratio peaked at 100% between 22:39:00 and 22:40:00.",
    "Error ratio peaked at 100% during 22:38:45–22:39:00.",
    "Error ratio peaked at 100% during 22:38:15–22:40:45.",
    "Error ratio peaked at 100% over the current window.",
  ];
  for (const claim of controls) {
    const c = check(claim);
    assertEquals([c.status, c.unsupportedNumbers], ["accepted", []], `${claim} ${c.reason ?? ""}`);
  }
  assertEquals(check("Error ratio peaked at 58.2% during 22:38:30–22:38:45.").unsupportedNumbers, ["58.2%"]);
});

Deno.test("exact bounds for non-peak values on the saved raw pilot evidence: a written range uses only pairs inside it", async () => {
  const runDir = `${PILOT}2026-12-06T04-42-06-576Z`;
  const snap = JSON.parse(await Deno.readTextFile(`${PILOT}snapshot.json`));
  const { docs } = await armDocs(snap, ["raw"]);
  const saved = JSON.parse(await Deno.readTextFile(`${runDir}/raw.json`)).calls[0].result.answer;
  const check = (claim: string) =>
    validateAnswer({ ...saved, findings: [{ ...saved.findings[0], claim, evidence_ids: ["E21", "E19"] }] }, docs[0].doc).findings[0];
  // Aligned err/req ratios: 22:38:30 58.24%, 22:38:45 91.21%; the first 100% pair is at 22:39:00, one step outside.
  for (const claim of ["Error ratio was 100% during 22:38:30–22:38:45.", "Error ratio was 100% at 22:38:45."]) {
    const r = check(claim);
    assertEquals([r.status, r.unsupportedNumbers], ["rejected", ["100%"]], claim);
  }
  const controls = [
    "Error ratio was 91.2% during 22:38:30–22:38:45.",
    "Error ratio was 58.2% at 22:38:30.",
    "Errors were 1.84 err/s during 22:38:30–22:38:45.",
    "Error ratio was 100% between 22:39:00 and 22:40:00.",
  ];
  for (const claim of controls) {
    const c = check(claim);
    assertEquals([c.status, c.unsupportedNumbers], ["accepted", []], `${claim} ${c.reason ?? ""}`);
  }
});

Deno.test("evidence labels: aggregated error ratios say whether they cover the whole window or an interval", async () => {
  const snap = JSON.parse(await Deno.readTextFile(`${PILOT}snapshot.json`));
  const { docs } = await armDocs(snap, ["summary", "selected"]);
  const line = (arm: string, id: string) => docs.find((d) => d.arm === arm)!.doc.text.split("\n").find((l) => l.startsWith(`${id} |`))!;
  assert(line("selected", "E9").includes("| whole-window error ratio 0.319 |"), line("selected", "E9"));
  assert(line("selected", "E10").includes("| whole-window error ratio 0.000 |"), line("selected", "E10"));
  assert(line("selected", "E11").includes("| interval error ratio 0.723 |"), line("selected", "E11"));
  assert(line("summary", "E21").includes("| whole-window error ratio 0.319 |"), line("summary", "E21"));
  // Other statistics keep their labels; no error ratio line is a bare "ratio" any more.
  assert(line("selected", "E12").includes("| max 23 ms |"));
  assert(line("selected", "E7").includes("| mean 2.01 req/s |"));
  for (const d of docs) assert(!/\| ratio \d/.test(d.doc.text), d.arm);
});

Deno.test("the shared system prompt explains the labels, limits peak wording and asks for the onset follow-up", () => {
  assert(SYSTEM_PROMPT.includes('"whole-window error ratio" is all errors divided by all requests over the item\'s whole window'));
  assert(SYSTEM_PROMPT.includes('"interval error ratio" is the same over a detail sub-range'));
  assert(SYSTEM_PROMPT.includes("A whole-window or interval error ratio is an aggregate, not a peak."));
  assert(SYSTEM_PROMPT.includes('Use "peak" or "maximum" (or "highest", "max") only for a number the cited items show as a measured maximum'));
  assert(SYSTEM_PROMPT.includes('write "over the current window" next to it'));
  assert(SYSTEM_PROMPT.includes("covers only the whole window, so that you cannot place the onset"));
  assert(SYSTEM_PROMPT.includes("ask for that follow-up instead of reporting the whole window as the finding's range"));
});

Deno.test("pilot 2 selected finding: the interval ratio described as a peak is rejected, as an interval ratio it is accepted", async () => {
  const runDir = `${PILOT}2026-12-06T13-27-36-635Z`;
  const snap = JSON.parse(await Deno.readTextFile(`${PILOT}snapshot.json`));
  const { docs } = await armDocs(snap, ["selected"]);
  const rec = JSON.parse(await Deno.readTextFile(`${runDir}/arm-selected.json`));
  const saved = rec.calls[0].result.answer;
  const f0 = saved.findings[0];
  // The saved finding: POST /api/tasks errorRatio 22:38:15–22:40:45, citing E9 (whole window 0.319), E10 (previous 0) and E11 (interval 0.723).
  assertEquals([f0.endpoint, f0.metric, f0.from, f0.to, f0.evidence_ids], [
    "POST /api/tasks",
    "errorRatio",
    "2026-12-05T22:38:15Z",
    "2026-12-05T22:40:45Z",
    ["E9", "E10", "E11"],
  ]);
  const check = (claim: string) => validateAnswer({ ...saved, findings: [{ ...f0, claim }] }, docs[0].doc);
  // The validator is unchanged: the saved wording is still rejected.
  const asSaved = check(f0.claim);
  assertEquals([asSaved.verdictState, asSaved.findings[0].unsupportedNumbers], ["unsupported_verdict", ["0.723"]]);
  // The same finding, with 0.723 described as the interval ratio it is.
  for (
    const claim of [
      "Error ratio breached the 0.050 threshold: 0.319 over the current window, up from 0.000 in the previous window, with an interval error ratio of 0.723 between 22:38:15Z and 22:40:45Z.",
      "Interval error ratio 0.723 between 22:38:15Z and 22:40:45Z, above the 0.050 threshold.",
    ]
  ) {
    const r = check(claim);
    assertEquals([r.verdictState, r.accepted, r.rejected, r.findings[0].unsupportedNumbers], ["incident", 1, 0, []], claim);
    assertEquals(r.findings[0].support.map((i) => i.id), ["E11"]);
  }
});

Deno.test("browser model: the panel's copy of the instructions, schema and user message equals the ai-proxy and benchmark", async () => {
  const browser = await import("../plugin/src/evidence/instructions.ts");
  assertEquals(browser.SYSTEM_PROMPT, SYSTEM_PROMPT);
  assertEquals(await sha256(browser.SYSTEM_PROMPT), await sha256(SYSTEM_PROMPT));
  assertEquals(browser.ANSWER_JSON_SCHEMA, ANSWER_JSON_SCHEMA);
  const first = { mode: "mock" as const, arm: "selected" as const, evidence: "E1 | x" };
  assertEquals(browser.userMessage(first), userMessage(first));
  const followUp = {
    ...first,
    previousAnswer: { verdict: "incident" as const, findings: [], follow_up: null },
    followUpEvidence: "Follow-up samples:\nE2 | y",
  };
  assertEquals(browser.userMessage(followUp), userMessage(followUp));
});
