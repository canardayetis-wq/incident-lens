// Can Arda Yetiş — ai-proxy: the only component that talks to the model provider.
// Credentials come from the host environment (ANTHROPIC_API_KEY, or an `ant auth login` profile when run on the host).
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  AnswerSchema,
  type InvestigateRequest,
  SYSTEM_PROMPT,
  userMessage,
} from "./schema.ts";
import {
  createHandler,
  type LiveResult,
  NoCredentialError,
} from "./handler.ts";

const MODEL = "claude-opus-5-5";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = typeof EFFORTS[number];
const effortEnv = Deno.env.get("AI_EFFORT") ?? "medium";
if (!EFFORTS.includes(effortEnv as Effort)) {
  throw new Error(`AI_EFFORT must be one of ${EFFORTS.join(", ")}`);
}
const EFFORT = effortEnv as Effort;
const LOG_PATH = Deno.env.get("AI_LOG_PATH") ??
  new URL("../runs/ai-calls.jsonl", import.meta.url).pathname;

let client: Anthropic | null = null;

async function live(req: InvestigateRequest): Promise<LiveResult> {
  try {
    client ??= new Anthropic();
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userMessage(req) }],
      output_config: {
        effort: EFFORT,
        format: betaZodOutputFormat(AnswerSchema),
      },
    });
    const u = response.usage;
    return {
      answer: response.parsed_output ?? null,
      usage: {
        input_tokens: u.input_tokens,
        output_tokens: u.output_tokens,
        cache_creation_input_tokens: u.cache_creation_input_tokens,
        cache_read_input_tokens: u.cache_read_input_tokens,
      },
      model: response.model,
      stopReason: response.stop_reason,
      fallbackRan: (u.iterations ?? []).some((i) =>
        i.type === "fallback_message"
      ),
    };
  } catch (e) {
    if (
      e instanceof Anthropic.AuthenticationError ||
      /could not resolve authentication|api key|credential/i.test(
        String((e as Error).message),
      )
    ) {
      throw new NoCredentialError("no usable credential");
    }
    if (e instanceof Anthropic.APIError) {
      // Status and error type only; the SDK never puts the key in these.
      throw new Error(`${e.status ?? "network"} ${e.constructor.name}`);
    }
    throw e;
  }
}

async function log(record: Record<string, unknown>) {
  await Deno.writeTextFile(LOG_PATH, JSON.stringify(record) + "\n", {
    append: true,
    create: true,
  });
}

const handler = createHandler({
  allowedOrigin: Deno.env.get("AI_ALLOWED_ORIGIN") ?? "http://localhost:3000",
  model: MODEL,
  effort: EFFORT,
  live,
  log,
});

const hostname = Deno.env.get("AI_PROXY_HOST") ?? "127.0.0.1";
const port = Number(Deno.env.get("AI_PROXY_PORT") ?? 8787);
Deno.serve({ hostname, port }, handler);
console.log(
  `ai-proxy on ${hostname}:${port}, model ${MODEL}, effort ${EFFORT}, log ${LOG_PATH}`,
);
