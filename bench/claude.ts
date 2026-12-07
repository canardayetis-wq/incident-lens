// Can Arda Yetiş
// One `claude -p` call per model request, on the owner's Claude subscription (docs/EVALUATION.md,
// "Execution mode"). Each call runs in a fresh empty directory with tools, MCP servers, plugins,
// CLAUDE.md, skills and slash commands off, and with a minimal environment that never carries an
// API key. The system prompt, user message and output schema are the ai-proxy's (ai-proxy/schema.ts),
// so the benchmark asks exactly what the panel's live path would ask.
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { AnswerSchema, type InvestigateRequest, SYSTEM_PROMPT, userMessage } from "../ai-proxy/schema.ts";
import { type ProxyCall, ProxyCallError, type ProxyResult, type Usage } from "../plugin/src/evidence/index.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_EFFORT = "medium";

/** The answer schema as JSON Schema, produced by the same SDK helper the ai-proxy uses. */
export const ANSWER_JSON_SCHEMA = JSON.stringify(betaZodOutputFormat(AnswerSchema).schema);

/** Flags that isolate a call. Fixed for every arm and every call; recorded in each run's config. */
export const ISOLATION_ARGS = [
  "--no-session-persistence",
  "--safe-mode", // no CLAUDE.md, skills, plugins, hooks, MCP servers, custom agents or output styles
  "--disable-slash-commands",
  "--strict-mcp-config",
  "--mcp-config",
  '{"mcpServers":{}}',
  "--tools",
  "", // no built-in tools
] as const;

/** Variables passed to the CLI. Everything else, including any ANTHROPIC_* or CLAUDE_CODE_* variable, is dropped. */
export const ENV_ALLOWLIST = ["HOME", "PATH", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TERM"];

/** Variables that would switch billing away from the subscription. The runner refuses to start if one is set. */
export const BILLING_OVERRIDES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

export interface CliConfig {
  /** The command that starts the CLI, e.g. ["claude"]; tests use a stub. */
  cli: string[];
  model: string;
  effort: string;
  timeoutMs: number;
}

export function buildArgs(c: Pick<CliConfig, "model" | "effort">): string[] {
  // The prompt goes to stdin: --tools and --mcp-config take several values and would swallow a positional prompt.
  return [
    "-p",
    "--output-format",
    "json",
    "--model",
    c.model,
    "--effort",
    c.effort,
    "--system-prompt",
    SYSTEM_PROMPT,
    "--json-schema",
    ANSWER_JSON_SCHEMA,
    ...ISOLATION_ARGS,
  ];
}

export function childEnv(parent: Record<string, string>): Record<string, string> {
  return Object.fromEntries(ENV_ALLOWLIST.filter((k) => parent[k] !== undefined).map((k) => [k, parent[k]]));
}

/** Everything recorded about one attempted call, successful or not. Never the prompt text or credentials. */
export interface Attempt {
  arm: string;
  phase: "first" | "follow_up";
  startedAt: string;
  wallMs: number;
  exitCode: number | null;
  timedOut: boolean;
  cwdWasEmpty: boolean;
  promptChars: number;
  promptSha256: string;
  ok: boolean;
  error?: string;
  subtype?: string;
  isError?: boolean;
  numTurns?: number;
  durationMs?: number;
  durationApiMs?: number;
  stopReason?: string | null;
  usage: Usage | null;
  models: Array<{ model: string; inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }>;
  modelMatches: boolean | null;
  /** Claude Code's own cost figure. Notional on a subscription: reported, never claimed as spend. */
  notionalCostUsd?: number;
  stderrTail?: string;
}

interface ResultMessage {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  duration_ms?: number;
  duration_api_ms?: number;
  num_turns?: number;
  result?: string;
  stop_reason?: string | null;
  total_cost_usd?: number;
  usage?: Partial<Usage>;
  modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number }>;
  structured_output?: unknown;
  errors?: string[];
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function usageOf(m: ResultMessage): Usage | null {
  const u = m.usage;
  if (!u || typeof u.input_tokens !== "number" || typeof u.output_tokens !== "number") {
    return null;
  }
  return {
    input_tokens: u.input_tokens,
    output_tokens: u.output_tokens,
    cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
    cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
  };
}

/** Did the requested model answer, and only it? null when the CLI reported no per-model usage. */
export function modelCheck(requested: string, modelUsage: ResultMessage["modelUsage"]): { models: Attempt["models"]; matches: boolean | null } {
  const models = Object.entries(modelUsage ?? {}).map(([model, u]) => ({
    model,
    inputTokens: u.inputTokens ?? 0,
    outputTokens: u.outputTokens ?? 0,
    cacheReadInputTokens: u.cacheReadInputTokens ?? 0,
    cacheCreationInputTokens: u.cacheCreationInputTokens ?? 0,
  }));
  if (models.length === 0) {
    return { models, matches: null };
  }
  return { models, matches: models.every((m) => m.model === requested || m.model.startsWith(`${requested}-`) || m.model.startsWith(`${requested}[`)) };
}

/**
 * A ProxyCall that runs the CLI, so the panel's own investigate() drives the benchmark: the same
 * validation, follow-up decision, failure handling and token totals. Every attempt is pushed to `attempts`.
 */
export function cliCall(config: CliConfig, arm: string, attempts: Attempt[], parentEnv: Record<string, string> = Deno.env.toObject()): ProxyCall {
  return async (req) => {
    const phase: Attempt["phase"] = req.followUpEvidence !== undefined ? "follow_up" : "first";
    // previousAnswer is the CLI's own earlier answer, already checked against AnswerSchema below.
    const prompt = userMessage(req as InvestigateRequest);
    const cwd = await Deno.makeTempDir({ prefix: "mis233-bench-" });
    const cwdWasEmpty = (await Array.fromAsync(Deno.readDir(cwd))).length === 0;
    const attempt: Attempt = {
      arm,
      phase,
      startedAt: new Date().toISOString(),
      wallMs: 0,
      exitCode: null,
      timedOut: false,
      cwdWasEmpty,
      promptChars: prompt.length,
      promptSha256: await sha256(prompt),
      ok: false,
      usage: null,
      models: [],
      modelMatches: null,
    };
    attempts.push(attempt);
    const started = performance.now();
    let stdout = "";
    try {
      const [cmd, ...pre] = config.cli;
      const child = new Deno.Command(cmd, {
        args: [...pre, ...buildArgs(config)],
        cwd,
        env: childEnv(parentEnv),
        clearEnv: true,
        stdin: "piped",
        stdout: "piped",
        stderr: "piped",
      }).spawn();
      const timer = setTimeout(() => {
        attempt.timedOut = true;
        try {
          child.kill("SIGTERM");
        } catch { /* already gone */ }
      }, config.timeoutMs);
      const writer = child.stdin.getWriter();
      await writer.write(new TextEncoder().encode(prompt));
      await writer.close();
      const out = await child.output();
      clearTimeout(timer);
      attempt.exitCode = out.code;
      stdout = new TextDecoder().decode(out.stdout);
      const stderr = new TextDecoder().decode(out.stderr);
      attempt.stderrTail = stderr.slice(-500) || undefined;
    } catch (e) {
      attempt.wallMs = Math.round(performance.now() - started);
      attempt.error = `could not run the CLI: ${(e as Error).message}`;
      // Unknown whether a request reached the model, so the usage is unresolved.
      throw new ProxyCallError(attempt.error, null, null, null);
    } finally {
      await Deno.remove(cwd, { recursive: true }).catch(() => undefined);
    }
    attempt.wallMs = Math.round(performance.now() - started);

    let msg: ResultMessage;
    try {
      msg = JSON.parse(stdout.trim());
    } catch {
      attempt.error = attempt.timedOut ? `timed out after ${config.timeoutMs} ms` : `no JSON result (exit ${attempt.exitCode})`;
      throw new ProxyCallError(attempt.error, null, null, null);
    }
    const usage = usageOf(msg);
    const { models, matches } = modelCheck(config.model, msg.modelUsage);
    Object.assign(attempt, {
      subtype: msg.subtype,
      isError: msg.is_error,
      numTurns: msg.num_turns,
      durationMs: msg.duration_ms,
      durationApiMs: msg.duration_api_ms,
      stopReason: msg.stop_reason ?? null,
      usage,
      models,
      modelMatches: matches,
      notionalCostUsd: msg.total_cost_usd,
    });
    // A request reached the model whenever usage is reported; without usage it is unknown.
    const providerCalled = usage ? true : null;
    if (msg.type !== "result" || msg.subtype !== "success" || msg.is_error) {
      attempt.error = `CLI result ${msg.subtype ?? msg.type ?? "unknown"}${msg.errors?.length ? `: ${msg.errors.join("; ")}` : ""}`;
      throw new ProxyCallError(attempt.error, attempt.exitCode, usage, providerCalled);
    }
    let raw: unknown = msg.structured_output;
    if (raw === undefined && typeof msg.result === "string") {
      try {
        raw = JSON.parse(msg.result);
      } catch {
        raw = undefined;
      }
    }
    const parsed = AnswerSchema.safeParse(raw);
    if (!parsed.success) {
      attempt.error = "answer does not match the output schema";
      throw new ProxyCallError(attempt.error, attempt.exitCode, usage, providerCalled);
    }
    if (!usage) {
      attempt.error = "the CLI reported no usage";
      throw new ProxyCallError(attempt.error, attempt.exitCode, null, null);
    }
    attempt.ok = true;
    const result: ProxyResult = {
      answer: parsed.data,
      usage,
      estimated: false,
      provider: "claude-code",
      model: models.map((m) => m.model).join(", ") || config.model,
      effort: config.effort,
      latencyMs: attempt.wallMs,
      // A model other than the requested one counts as a fallback and is excluded from the comparison.
      fallbackRan: matches === false,
      stopReason: msg.stop_reason ?? null,
    };
    return result;
  };
}

export interface Preflight {
  ok: boolean;
  problems: string[];
  cliVersion: string | null;
  authMethod: string | null;
  apiProvider: string | null;
  subscriptionType: string | null;
}

/** Checks that need no model call: no billing override, CLI present, signed in through claude.ai. */
export async function preflight(config: CliConfig, parentEnv: Record<string, string> = Deno.env.toObject()): Promise<Preflight> {
  const problems: string[] = [];
  for (const k of BILLING_OVERRIDES) {
    if (parentEnv[k]) {
      problems.push(`${k} is set; unset it so the subscription is used, not API billing`);
    }
  }
  const run = async (args: string[]) => {
    const [cmd, ...pre] = config.cli;
    const out = await new Deno.Command(cmd, { args: [...pre, ...args], env: childEnv(parentEnv), clearEnv: true, stdout: "piped", stderr: "piped" }).output();
    return { code: out.code, text: new TextDecoder().decode(out.stdout).trim() };
  };
  let cliVersion: string | null = null;
  let auth: Record<string, unknown> = {};
  try {
    const v = await run(["--version"]);
    cliVersion = v.code === 0 ? v.text : null;
    const a = await run(["auth", "status", "--json"]);
    auth = a.code === 0 ? JSON.parse(a.text) : {};
  } catch (e) {
    problems.push(`could not run the CLI: ${(e as Error).message}`);
  }
  if (!cliVersion) {
    problems.push("claude --version failed");
  }
  if (auth.loggedIn !== true) {
    problems.push("not signed in (claude auth status)");
  }
  if (auth.authMethod !== "claude.ai") {
    problems.push(`auth method is ${String(auth.authMethod ?? "unknown")}, expected claude.ai (subscription)`);
  }
  if (auth.apiProvider !== undefined && auth.apiProvider !== "firstParty") {
    problems.push(`API provider is ${String(auth.apiProvider)}, expected firstParty`);
  }
  return {
    ok: problems.length === 0,
    problems,
    cliVersion,
    authMethod: typeof auth.authMethod === "string" ? auth.authMethod : null,
    apiProvider: typeof auth.apiProvider === "string" ? auth.apiProvider : null,
    subscriptionType: typeof auth.subscriptionType === "string" ? auth.subscriptionType : null,
  };
}
