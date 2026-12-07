// Can Arda Yetiş
// Stage 4 benchmark commands (docs/EVALUATION.md). Only `run --live` calls a model.
//
//   deno task bench snapshot --run runs/<id>.json [--incident <name>] [--grafana http://127.0.0.1:3000]
//   deno task bench plan --snapshot runs/bench/<incident>/snapshot.json [--model m] [--effort e]
//   deno task bench replay --run runs/bench/<incident>/<run time>   (re-validates saved answers; no model call)
//   deno task bench run  --snapshot runs/bench/<incident>/snapshot.json --live [--model m] [--effort e] [--arms raw,summary,selected]
import type { Arm } from "../plugin/src/evidence/index.ts";
import { type CliConfig, DEFAULT_EFFORT, DEFAULT_MODEL, preflight } from "./claude.ts";
import { armDocs, ARMS, configRecord, replayRun, runBenchmark } from "./runner.ts";
import { type Snapshot, takeSnapshot, windowForRun } from "./snapshot.ts";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname);
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export interface Deps {
  /** The CLI command; tests pass a stub. */
  cli?: string[];
  env?: Record<string, string>;
  fetchFn?: typeof fetch;
  log?: (line: string) => void;
  now?: () => Date;
  /** Where runs/bench/ is written; tests use a temp dir. Default: the project root. */
  outRoot?: string;
}

function flags(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      throw new Error(`unexpected argument ${a}`);
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out[a.slice(2)] = true;
    } else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

const str = (f: Record<string, string | true>, k: string): string | undefined => (typeof f[k] === "string" ? (f[k] as string) : undefined);
const abs = (p: string) => (p.startsWith("/") ? p : `${ROOT}${p}`);
const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, "-");

function cliConfig(f: Record<string, string | true>, deps: Deps): CliConfig {
  const effort = str(f, "effort") ?? DEFAULT_EFFORT;
  if (!EFFORTS.includes(effort)) {
    throw new Error(`--effort must be one of ${EFFORTS.join(", ")}`);
  }
  return {
    cli: deps.cli ?? ["claude"],
    model: str(f, "model") ?? DEFAULT_MODEL,
    effort,
    timeoutMs: Number(str(f, "timeout-ms") ?? 300_000),
  };
}

function arms(f: Record<string, string | true>): Arm[] {
  const list = (str(f, "arms") ?? ARMS.join(",")).split(",").map((s) => s.trim()) as Arm[];
  for (const a of list) {
    if (!ARMS.includes(a)) {
      throw new Error(`unknown arm ${a}`);
    }
  }
  return list;
}

async function readSnapshot(path: string): Promise<{ snapshot: Snapshot; text: string }> {
  const text = await Deno.readTextFile(abs(path));
  return { snapshot: JSON.parse(text) as Snapshot, text };
}

/** Returns the process exit code. */
export async function main(argv: string[], deps: Deps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const now = deps.now ?? (() => new Date());
  const outRoot = deps.outRoot ?? ROOT;
  const [cmd, ...rest] = argv;
  const f = flags(rest);

  if (cmd === "snapshot") {
    const runPath = str(f, "run");
    const record = runPath ? JSON.parse(await Deno.readTextFile(abs(runPath))) : null;
    const window = record ? windowForRun(record) : null;
    const from = str(f, "from") ? Date.parse(str(f, "from")!) : window?.from;
    const to = str(f, "to") ? Date.parse(str(f, "to")!) : window?.to;
    if (from === undefined || to === undefined || !(to > from)) {
      throw new Error("give --run <record> or --from and --to (ISO times)");
    }
    const incident = str(f, "incident") ?? (runPath ? runPath.split("/").pop()!.replace(/\.json$/, "") : `window-${stamp(new Date(from))}`);
    const dashboard = JSON.parse(await Deno.readTextFile(`${ROOT}stack/grafana/dashboards/incident-lens.json`));
    const pluginVersion = (JSON.parse(await Deno.readTextFile(`${ROOT}plugin/package.json`)) as { version?: string }).version ?? null;
    const snap = await takeSnapshot({
      grafanaUrl: str(f, "grafana") ?? "http://127.0.0.1:3000",
      dashboard,
      incident,
      runRecord: runPath ?? null,
      from,
      to,
      pluginVersion,
      fetchFn: deps.fetchFn,
    });
    const dir = `${outRoot}runs/bench/${incident}`;
    await Deno.mkdir(dir, { recursive: true });
    await Deno.writeTextFile(`${dir}/snapshot.json`, JSON.stringify(snap, null, 2) + "\n");
    log(
      `snapshot ${incident}: ${new Date(from).toISOString()} – ${new Date(to).toISOString()}, ${
        Object.keys(snap.response.results).length
      } queries → runs/bench/${incident}/snapshot.json`,
    );
    return 0;
  }

  if (cmd === "plan") {
    const path = str(f, "snapshot");
    if (!path) {
      throw new Error("plan needs --snapshot <path>");
    }
    const { snapshot, text } = await readSnapshot(path);
    const config = cliConfig(f, deps);
    const { prepared, docs } = await armDocs(snapshot, arms(f));
    const cfg = await configRecord(snapshot, text, config, docs, prepared, { cliVersion: null, subscriptionType: null });
    log(`plan ${cfg.incident} (no model calls): ${cfg.from} – ${cfg.to}, step ${cfg.stepMs} ms (${cfg.stepSource})`);
    log(`command per call: ${[...config.cli, ...cfg.args].map((a) => (a === "" ? '""' : /[\s{}"]/.test(a) ? `'${a}'` : a)).join(" ")} < prompt`);
    for (const e of cfg.evidence) {
      log(`  ${e.arm.padEnd(8)} ${String(e.chars).padStart(7)} chars  ${String(e.items).padStart(4)} items  ${e.gaps} gaps  sha256 ${e.sha256.slice(0, 12)}`);
    }
    // Traffic changes are judged against the previous window; warn when it cannot serve as a baseline.
    const all = docs.find((d) => d.arm === "summary") ?? docs[0];
    // Only endpoints with traffic now: a route idle in both windows has no change to judge.
    const active = new Set(all.doc.items.filter((i) => i.metric === "traffic" && i.window === "current" && i.value > 0).map((i) => i.endpoint));
    const baselineGaps = all.doc.gaps.filter((g) => g.metric === "baseline" && active.has(g.endpoint)).map((g) => `${g.endpoint} (${g.reason})`);
    if (baselineGaps.length) {
      log(`warning: no usable baseline for ${baselineGaps.join(", ")}; traffic changes cannot be judged. Run scenarios with a baseline of at least 540 s.`);
    }
    const dir = `${outRoot}runs/bench/${snapshot.incident}`;
    await Deno.mkdir(dir, { recursive: true });
    await Deno.writeTextFile(`${dir}/plan.json`, JSON.stringify({ ...cfg, baselineGaps }, null, 2) + "\n");
    for (const d of docs) {
      await Deno.writeTextFile(`${dir}/plan.${d.arm}.evidence.txt`, d.doc.text + "\n");
    }
    return 0;
  }

  if (cmd === "replay") {
    const dir = str(f, "run");
    if (!dir) {
      throw new Error("replay needs --run runs/bench/<incident>/<run time>");
    }
    const runDir = abs(dir).replace(/\/$/, "");
    const { snapshot } = await readSnapshot(`${runDir.slice(0, runDir.lastIndexOf("/"))}/snapshot.json`);
    const arms = await replayRun(runDir, snapshot);
    const show = (o: (typeof arms)[number]["before"]) => (o ? `${o.verdictState}, ${o.accepted} accepted / ${o.rejected} rejected` : "–");
    log(`replay ${runDir.slice(outRoot.length)} (no model calls)`);
    for (const a of arms) {
      log(
        `  ${a.arm.padEnd(8)} evidence text ${a.evidenceMatches ? "matches" : "differs"}, items ${
          a.itemsMatch === null ? "unknown (no record)" : a.itemsMatch ? "match" : "DIFFER"
        } · before: ${show(a.before)} · after: ${show(a.after)} · ${a.source}`,
      );
      for (const fd of a.after?.findings ?? []) {
        log(`    ${fd.status}${fd.reason ? ` (${fd.reason})` : ""}: ${fd.claim}`);
      }
    }
    // Written beside the run folder, so the run's own files stay as they were.
    const out = `${runDir}.replay-${stamp(now())}.json`;
    await Deno.writeTextFile(out, JSON.stringify({ run: runDir.slice(outRoot.length), replayedAt: now().toISOString(), arms }, null, 2) + "\n");
    log(`replay → ${out.slice(outRoot.length)}`);
    // Validation reads the items; the text may differ when only its rendering changed (e.g. the error-ratio labels).
    return arms.every((a) => a.itemsMatch !== false) ? 0 : 1;
  }

  if (cmd === "run") {
    const path = str(f, "snapshot");
    if (!path) {
      throw new Error("run needs --snapshot <path>");
    }
    if (f.live !== true) {
      log("refusing: `run` calls the model on your Claude subscription. Add --live to confirm, or use `plan` for a dry run.");
      return 2;
    }
    const config = cliConfig(f, deps);
    const env = deps.env ?? Deno.env.toObject();
    const pre = await preflight(config, env);
    if (!pre.ok) {
      log(`preflight failed, no model call made:\n- ${pre.problems.join("\n- ")}`);
      return 3;
    }
    const { snapshot, text } = await readSnapshot(path);
    const outDir = `${outRoot}runs/bench/${snapshot.incident}/${stamp(now())}`;
    log(
      `live run ${snapshot.incident}: model ${config.model}, effort ${config.effort}, CLI ${pre.cliVersion}, plan ${pre.subscriptionType ?? "unknown"} → ${
        outDir.slice(outRoot.length)
      }`,
    );
    const res = await runBenchmark({
      snapshot,
      snapshotText: text,
      config,
      outDir,
      arms: arms(f),
      cliVersion: pre.cliVersion,
      subscriptionType: pre.subscriptionType,
      env,
    });
    for (const r of res.rows) {
      log(
        `  ${r.arm.padEnd(8)} ${r.status.padEnd(16)} total ${r.totalTokens} tokens over ${r.calls} call(s), ${r.wallMs} ms, models ${
          r.models.join(", ") || "–"
        }`,
      );
    }
    return res.rows.every((r) => r.complete) ? 0 : 1;
  }

  log("usage: run.ts snapshot --run <record> | plan --snapshot <path> | replay --run <run dir> | run --snapshot <path> --live");
  return 64;
}

if (import.meta.main) {
  try {
    Deno.exit(await main(Deno.args));
  } catch (e) {
    console.error((e as Error).message);
    Deno.exit(1);
  }
}
