// Can Arda Yetiş
// The stage 4 benchmark: one incident snapshot, three evidence arms, the panel's own investigation
// logic, one `claude -p` call per model request. It records what happened and scores nothing:
// scoring against the expected answers belongs to eval/.
import {
  type Arm,
  type CheckedAnswer,
  decideFollowUp,
  type EvidenceDoc,
  evidenceFor,
  investigate,
  type Investigation,
  prepareAnalysis,
  type Prepared,
  validateAnswer,
} from "../plugin/src/evidence/index.ts";
import { SYSTEM_PROMPT } from "../ai-proxy/schema.ts";
import { ANSWER_JSON_SCHEMA, type Attempt, buildArgs, cliCall, type CliConfig, ISOLATION_ARGS } from "./claude.ts";
import { framesFromResponse, sha256, type Snapshot } from "./snapshot.ts";

export const ARMS: Arm[] = ["raw", "summary", "selected"];

/** File name of an arm's detailed record. Never `summary.json`, which is the run-level report. */
export const armRecordName = (arm: Arm) => `arm-${arm}.json`;

export interface ArmDoc {
  arm: Arm;
  doc: EvidenceDoc;
  chars: number;
  sha256: string;
}

/** The three evidence documents, built from the snapshot exactly as the panel builds them. */
export async function armDocs(snapshot: Snapshot, arms: Arm[] = ARMS): Promise<{ prepared: Prepared; docs: ArmDoc[] }> {
  const frames = framesFromResponse(snapshot.response);
  const prepared = prepareAnalysis(frames, snapshot.from, snapshot.to, snapshot.panelOptions, snapshot.requestIntervalMs);
  const docs: ArmDoc[] = [];
  for (const arm of arms) {
    const doc = evidenceFor(arm, prepared, snapshot.from, snapshot.to);
    if (!doc) {
      throw new Error(`no evidence for ${arm}: the query step is unknown (${prepared.step.source})`);
    }
    docs.push({ arm, doc, chars: doc.text.length, sha256: await sha256(doc.text) });
  }
  return { prepared, docs };
}

export interface RunConfigRecord {
  incident: string;
  snapshotSha256: string;
  responseSha256: string;
  from: string;
  to: string;
  model: string;
  effort: string;
  timeoutMs: number;
  cli: string[];
  cliVersion: string | null;
  subscriptionType: string | null;
  /** Every flag except the system prompt and schema text, which are recorded by hash. */
  args: string[];
  isolation: readonly string[];
  systemPromptSha256: string;
  schemaSha256: string;
  armOrder: Arm[];
  evidence: Array<{ arm: Arm; chars: number; sha256: string; items: number; gaps: number }>;
  stepMs: number | null;
  stepSource: string;
  startedAt: string;
}

export async function configRecord(
  snapshot: Snapshot,
  snapshotText: string,
  config: CliConfig,
  docs: ArmDoc[],
  prepared: Prepared,
  extra: { cliVersion: string | null; subscriptionType: string | null },
): Promise<RunConfigRecord> {
  const args = buildArgs(config).map((a) => (a === SYSTEM_PROMPT ? "<system prompt>" : a === ANSWER_JSON_SCHEMA ? "<answer schema>" : a));
  return {
    incident: snapshot.incident,
    snapshotSha256: await sha256(snapshotText),
    responseSha256: snapshot.responseSha256,
    from: new Date(snapshot.from).toISOString(),
    to: new Date(snapshot.to).toISOString(),
    model: config.model,
    effort: config.effort,
    timeoutMs: config.timeoutMs,
    cli: config.cli,
    cliVersion: extra.cliVersion,
    subscriptionType: extra.subscriptionType,
    args,
    isolation: ISOLATION_ARGS,
    systemPromptSha256: await sha256(SYSTEM_PROMPT),
    schemaSha256: await sha256(ANSWER_JSON_SCHEMA),
    armOrder: docs.map((d) => d.arm),
    evidence: docs.map((d) => ({ arm: d.arm, chars: d.chars, sha256: d.sha256, items: d.doc.items.length, gaps: d.doc.gaps.length })),
    stepMs: prepared.step.ms,
    stepSource: prepared.step.source,
    startedAt: new Date().toISOString(),
  };
}

export interface ArmSummary {
  arm: Arm;
  status: Investigation["status"];
  complete: boolean;
  calls: number;
  /** Uncached input, cache writes and cache reads, summed over every call with known usage. */
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  /** input + cache creation + cache read + output: what sumTokens reports as total. */
  totalTokens: number;
  unresolvedCalls: number;
  wallMs: number;
  apiMs: number;
  turns: number;
  models: string[];
  /** false when any call answered with a model other than the requested one. */
  modelMatches: boolean | null;
  verdict: string | null;
  verdictState: string | null;
  accepted: number;
  rejected: number;
  unsupportedNumbers: number;
  followUp: string;
  evidenceChars: number;
  notionalCostUsd: number;
  error?: string;
}

export function summarize(arm: Arm, inv: Investigation, attempts: Attempt[], evidenceChars: number): ArmSummary {
  const mine = attempts.filter((a) => a.arm === arm);
  const sum = (f: (a: Attempt) => number) => mine.reduce((s, a) => s + f(a), 0);
  const known = mine.filter((a) => a.usage);
  const matches = mine.map((a) => a.modelMatches);
  return {
    arm,
    status: inv.status,
    complete: inv.totals.complete,
    calls: inv.totals.calls,
    inputTokens: known.reduce((s, a) => s + a.usage!.input_tokens, 0),
    cacheCreationTokens: known.reduce((s, a) => s + (a.usage!.cache_creation_input_tokens ?? 0), 0),
    cacheReadTokens: known.reduce((s, a) => s + (a.usage!.cache_read_input_tokens ?? 0), 0),
    outputTokens: inv.totals.output,
    totalTokens: inv.totals.total,
    unresolvedCalls: inv.totals.unresolvedCalls,
    wallMs: sum((a) => a.wallMs),
    apiMs: sum((a) => a.durationApiMs ?? 0),
    turns: sum((a) => a.numTurns ?? 0),
    models: [...new Set(mine.flatMap((a) => a.models.map((m) => m.model)))],
    modelMatches: matches.includes(false) ? false : matches.every((m) => m === true) && matches.length > 0 ? true : null,
    verdict: inv.final?.verdict ?? null,
    verdictState: inv.final?.verdictState ?? null,
    accepted: inv.final?.accepted ?? 0,
    rejected: inv.final?.rejected ?? 0,
    unsupportedNumbers: inv.final?.unsupportedNumbers ?? 0,
    followUp: inv.followUp.status,
    evidenceChars,
    notionalCostUsd: Math.round(sum((a) => a.notionalCostUsd ?? 0) * 1e6) / 1e6,
    ...(inv.error ? { error: inv.error } : {}),
  };
}

export function summaryMarkdown(cfg: RunConfigRecord, rows: ArmSummary[]): string {
  const head = [
    `# Benchmark ${cfg.incident} · ${cfg.startedAt}`,
    "",
    `Window ${cfg.from} – ${cfg.to} · model ${cfg.model} · effort ${cfg.effort} · CLI ${
      cfg.cliVersion ?? "unknown"
    } · step ${cfg.stepMs} ms (${cfg.stepSource})`,
    "",
    "Claude Code measurements on a subscription. Token counts are the CLI's reported usage; the cost column is Claude Code's notional figure, not money spent. Not scored here (see eval/).",
    "",
    "| Arm | Status | Complete | Calls | Input | Cache write | Cache read | Output | Total | Unresolved | Wall ms | API ms | Turns | Models | Model ok | Verdict | Accepted | Rejected | Unsupported nos. | Follow-up | Evidence chars |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const body = rows.map((r) =>
    `| ${r.arm} | ${r.status} | ${
      r.complete ? "yes" : "no"
    } | ${r.calls} | ${r.inputTokens} | ${r.cacheCreationTokens} | ${r.cacheReadTokens} | ${r.outputTokens} | ${r.totalTokens} | ${r.unresolvedCalls} | ${r.wallMs} | ${r.apiMs} | ${r.turns} | ${
      r.models.join(", ") || "–"
    } | ${r.modelMatches === null ? "unknown" : r.modelMatches ? "yes" : "NO"} | ${
      r.verdict ?? "–"
    } | ${r.accepted} | ${r.rejected} | ${r.unsupportedNumbers} | ${r.followUp} | ${r.evidenceChars} |`
  );
  const notes = rows.filter((r) => r.error).map((r) => `- ${r.arm}: ${r.error}`);
  return [...head, ...body, ...(notes.length ? ["", "Errors", ...notes] : []), ""].join("\n");
}

export interface BenchResult {
  outDir: string;
  config: RunConfigRecord;
  rows: ArmSummary[];
  attempts: Attempt[];
}

/**
 * Runs every arm in order, one fresh CLI process per model request. Arms never share a session.
 * Writes config.json, <arm>.evidence.txt, arm-<arm>.json (the arm's investigation), attempts.json, and the run-level
 * report summary.json and summary.md. The arm prefix keeps the summary arm's record apart from summary.json.
 */
export async function runBenchmark(opts: {
  snapshot: Snapshot;
  snapshotText: string;
  config: CliConfig;
  outDir: string;
  arms?: Arm[];
  cliVersion: string | null;
  subscriptionType: string | null;
  env?: Record<string, string>;
}): Promise<BenchResult> {
  const { prepared, docs } = await armDocs(opts.snapshot, opts.arms ?? ARMS);
  const cfg = await configRecord(opts.snapshot, opts.snapshotText, opts.config, docs, prepared, opts);
  await Deno.mkdir(opts.outDir, { recursive: true });
  const write = (name: string, data: unknown) =>
    Deno.writeTextFile(`${opts.outDir}/${name}`, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
  await write("config.json", cfg);
  const attempts: Attempt[] = [];
  const rows: ArmSummary[] = [];
  for (const d of docs) {
    await write(`${d.arm}.evidence.txt`, d.doc.text + "\n");
    const inv = await investigate(d.doc, prepared.grouped, "live", cliCall(opts.config, d.arm, attempts, opts.env));
    // The doc's evidence text is already in <arm>.evidence.txt; keep the investigation record lean.
    await write(armRecordName(d.arm), { arm: d.arm, ...inv, doc: { ...inv.doc, text: undefined } });
    rows.push(summarize(d.arm, inv, attempts, d.chars));
    await write("attempts.json", attempts);
  }
  await write("summary.json", rows);
  await write("summary.md", summaryMarkdown(cfg, rows));
  return { outDir: opts.outDir, config: cfg, rows, attempts };
}

export interface ReplayArm {
  arm: Arm;
  /** Where the saved answer came from, or why there is none. */
  source: string;
  /** The rebuilt evidence text has the hash recorded in config.json (false once the rendering changed, e.g. labels). */
  evidenceMatches: boolean;
  /** The rebuilt items, gaps, window and thresholds equal the saved record's: what the validator reads. null without a record. */
  itemsMatch: boolean | null;
  before: ReplayOutcome | null;
  after: ReplayOutcome | null;
}

export interface ReplayOutcome {
  verdictState: string;
  accepted: number;
  rejected: number;
  findings: Array<
    {
      status: string;
      endpoint: string;
      metric: string;
      from: string;
      to: string;
      claim: string;
      evidence_ids: string[];
      reason?: string;
      support: string[];
      denominator: string[];
      baseline: string[];
    }
  >;
}

const outcome = (a: CheckedAnswer | null): ReplayOutcome | null =>
  a && {
    verdictState: a.verdictState,
    accepted: a.accepted,
    rejected: a.rejected,
    findings: a.findings.map((f) => ({
      status: f.status,
      endpoint: f.endpoint,
      metric: f.metric,
      from: f.from,
      to: f.to,
      claim: f.claim,
      evidence_ids: f.evidence_ids,
      ...(f.reason ? { reason: f.reason } : {}),
      support: f.support.map((i) => i.id),
      denominator: (f.denominator ?? []).map((i) => i.id),
      baseline: f.baseline.map((i) => i.id),
    })),
  };

/**
 * Re-validates the answers saved by a live run with the current validator. No CLI and no model call:
 * the evidence is rebuilt from the stored snapshot and checked against the run's recorded hashes (text) and the
 * saved record's items (what validation reads; unchanged when only the rendering of the text changed).
 * Reads arm-<arm>.json, or the pre-fix <arm>.json; a summary arm whose record was overwritten by the
 * run-level summary.json (first pilot) is reported as lost.
 */
/** The parts of an evidence document that validation reads, without its rendered text. */
const docContent = (d: Partial<EvidenceDoc> | undefined) => d ? JSON.stringify([d.from, d.to, d.stepMs, d.thresholds, d.endpoints, d.items, d.gaps]) : "";

export async function replayRun(runDir: string, snapshot: Snapshot): Promise<ReplayArm[]> {
  const cfg = JSON.parse(await Deno.readTextFile(`${runDir}/config.json`)) as RunConfigRecord;
  const arms = cfg.armOrder;
  const { prepared, docs } = await armDocs(snapshot, arms);
  const out: ReplayArm[] = [];
  for (const d of docs) {
    const recorded = cfg.evidence.find((e) => e.arm === d.arm)?.sha256;
    const evidenceMatches = recorded === d.sha256;
    let source = armRecordName(d.arm);
    let rec: unknown = null;
    for (const name of [armRecordName(d.arm), `${d.arm}.json`]) {
      try {
        rec = JSON.parse(await Deno.readTextFile(`${runDir}/${name}`));
        source = name;
        break;
      } catch {
        rec = null;
      }
    }
    if (!rec || Array.isArray(rec)) {
      out.push({
        arm: d.arm,
        source: Array.isArray(rec) ? `${source} holds the run-level summary: the arm's record was overwritten` : "no saved record",
        evidenceMatches,
        itemsMatch: null,
        before: null,
        after: null,
      });
      continue;
    }
    const inv = rec as Investigation;
    // The saved doc holds the follow-up items after the first ones when a follow-up was accepted.
    const fuItems = inv.followUp?.status === "accepted" ? inv.followUp.items : [];
    const itemsMatch = docContent((rec as { doc?: Partial<EvidenceDoc> }).doc) ===
      docContent({ ...d.doc, items: [...d.doc.items, ...fuItems] });
    const firstAnswer = inv.calls.find((c) => c.phase === "first" && c.ok)?.result?.answer;
    if (!firstAnswer) {
      out.push({ arm: d.arm, source: `${source}: no successful first answer`, evidenceMatches, itemsMatch, before: outcome(inv.final), after: null });
      continue;
    }
    let after = validateAnswer(firstAnswer, d.doc);
    const second = inv.calls.find((c) => c.phase === "follow_up" && c.ok)?.result?.answer;
    if (second) {
      const fu = decideFollowUp(firstAnswer, d.doc, prepared.grouped, false);
      if (fu.status === "accepted") {
        const merged = { ...d.doc, items: [...d.doc.items, ...fu.items], text: `${d.doc.text}\n${fu.text}` };
        after = validateAnswer({ ...second, follow_up: null }, merged);
      }
    }
    out.push({ arm: d.arm, source, evidenceMatches, itemsMatch, before: outcome(inv.final), after: outcome(after) });
  }
  return out;
}
