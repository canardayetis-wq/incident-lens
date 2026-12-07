// Can Arda Yetiş
// A stand-in for the `claude` CLI in tests. It never contacts a model. Usage:
//   deno run -A --config bench/deno.json bench/testdata/stub-claude.ts <scenario.json> <claude args...>
// Each invocation logs what it received (argv, cwd and its contents, env names, stdin) to the
// scenario's log file and answers with the scenario's next response.
import { mockAnswer } from "../../ai-proxy/mock.ts";

interface StubResponse {
  kind: "mock" | "error" | "garbage" | "invalid" | "sleep";
  /** Models reported in modelUsage; default: the requested --model. */
  models?: string[];
  usage?: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  /** Put the answer in `result` as text instead of `structured_output`. */
  asText?: boolean;
  sleepMs?: number;
  exitCode?: number;
}

interface Scenario {
  log: string;
  state: string;
  responses: StubResponse[];
  version?: string;
  auth?: Record<string, unknown>;
}

const [scenarioPath, ...args] = Deno.args;
const scenario = JSON.parse(await Deno.readTextFile(scenarioPath)) as Scenario;
const out = (s: string) => Deno.stdout.write(new TextEncoder().encode(s));

if (args[0] === "--version") {
  await out(`${scenario.version ?? "2.1.335 (Claude Code)"}\n`);
  Deno.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  await out(JSON.stringify(scenario.auth ?? { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "pro" }) + "\n");
  Deno.exit(0);
}

const stdin = await new Response(Deno.stdin.readable).text();
const cwd = Deno.cwd();
const entries = (await Array.fromAsync(Deno.readDir(cwd))).map((e) => e.name);
await Deno.writeTextFile(
  scenario.log,
  JSON.stringify({ argv: args, cwd, cwdEntries: entries, envKeys: Object.keys(Deno.env.toObject()).sort(), stdin }) + "\n",
  { append: true },
);
let n = 0;
try {
  n = Number(await Deno.readTextFile(scenario.state));
} catch { /* first call */ }
await Deno.writeTextFile(scenario.state, String(n + 1));
const r: StubResponse = scenario.responses[n] ?? { kind: "garbage" };

const model = args[args.indexOf("--model") + 1];
const usage = r.usage ?? { input_tokens: 1200, output_tokens: 300, cache_creation_input_tokens: 4000, cache_read_input_tokens: 0 };
const modelUsage = Object.fromEntries((r.models ?? [model]).map((m) => [m, {
  inputTokens: usage.input_tokens,
  outputTokens: usage.output_tokens,
  cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
  cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
  costUSD: 0.01,
  contextWindow: 200000,
  maxOutputTokens: 32000,
}]));
const base = {
  type: "result",
  duration_ms: 1500,
  duration_api_ms: 1400,
  num_turns: 1,
  session_id: "stub",
  uuid: "stub",
  total_cost_usd: 0.01,
  usage,
  modelUsage,
  permission_denials: [],
};

switch (r.kind) {
  case "mock": {
    const answer = mockAnswer({
      mode: "live",
      arm: "selected",
      evidence: stdin,
      followUpEvidence: stdin.includes("Your first answer:") ? stdin : undefined,
    });
    const msg = r.asText
      ? { ...base, subtype: "success", is_error: false, result: JSON.stringify(answer), stop_reason: "end_turn" }
      : { ...base, subtype: "success", is_error: false, result: "", structured_output: answer, stop_reason: "end_turn" };
    await out(JSON.stringify(msg) + "\n");
    Deno.exit(r.exitCode ?? 0);
    break;
  }
  case "invalid":
    await out(
      JSON.stringify({ ...base, subtype: "success", is_error: false, result: "", structured_output: { verdict: "maybe" }, stop_reason: "end_turn" }) + "\n",
    );
    Deno.exit(0);
    break;
  case "error":
    await out(JSON.stringify({ ...base, subtype: "error_during_execution", is_error: true, errors: ["stub: overloaded"] }) + "\n");
    Deno.exit(r.exitCode ?? 1);
    break;
  case "sleep":
    await new Promise((res) => setTimeout(res, r.sleepMs ?? 10_000));
    Deno.exit(0);
    break;
  default:
    await out("this is not JSON\n");
    Deno.exit(r.exitCode ?? 1);
}
