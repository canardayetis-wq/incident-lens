// Can Arda Yetiş — ai-proxy request handling (docs/EVIDENCE.md, "Provider proxy").
// The credential never leaves this process: it is not logged, not returned and not read from the request.
import {
  type Answer,
  AnswerSchema,
  type InvestigateRequest,
} from "./schema.ts";
import { mockAnswer, mockUsage } from "./mock.ts";

export const MAX_BODY = 256 * 1024;
const FIELDS = new Set([
  "mode",
  "arm",
  "evidence",
  "previousAnswer",
  "followUpEvidence",
]);

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
}

export interface LiveResult {
  answer: Answer | null;
  usage: Usage;
  model: string;
  stopReason: string | null;
  fallbackRan: boolean;
}

/** Raised by the live provider when no usable credential exists on the host. */
export class NoCredentialError extends Error {}

export interface Deps {
  allowedOrigin: string;
  model: string;
  effort: string;
  live: (req: InvestigateRequest) => Promise<LiveResult>;
  log: (record: Record<string, unknown>) => Promise<void>;
  now?: () => number;
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Validate the body: only the documented fields, the right types, and a follow-up only with its first answer. */
export function parseRequest(body: unknown): InvestigateRequest | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "body must be a JSON object";
  }
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => !FIELDS.has(k));
  if (extra.length) {
    return `unexpected field(s): ${extra.join(", ")}`;
  }
  if (b.mode !== "mock" && b.mode !== "live") {
    return "mode must be mock or live";
  }
  if (b.arm !== "raw" && b.arm !== "summary" && b.arm !== "selected") {
    return "arm must be raw, summary or selected";
  }
  if (typeof b.evidence !== "string" || b.evidence.trim() === "") {
    return "evidence must be a non-empty string";
  }
  const hasPrev = b.previousAnswer !== undefined;
  const hasFollow = b.followUpEvidence !== undefined;
  if (hasPrev !== hasFollow) {
    return "previousAnswer and followUpEvidence go together";
  }
  if (hasFollow && typeof b.followUpEvidence !== "string") {
    return "followUpEvidence must be a string";
  }
  let previousAnswer: Answer | undefined;
  if (hasPrev) {
    const p = AnswerSchema.safeParse(b.previousAnswer);
    if (!p.success) {
      return "previousAnswer does not match the answer schema";
    }
    previousAnswer = p.data;
  }
  return {
    mode: b.mode,
    arm: b.arm,
    evidence: b.evidence,
    ...(hasPrev
      ? { previousAnswer, followUpEvidence: b.followUpEvidence as string }
      : {}),
  };
}

export function createHandler(deps: Deps): (req: Request) => Promise<Response> {
  const now = deps.now ?? (() => performance.now());

  const cors = (origin: string | null): Record<string, string> =>
    origin === deps.allowedOrigin
      ? {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "POST, GET, OPTIONS",
        "access-control-allow-headers": "content-type",
        "vary": "origin",
      }
      : {};

  return async (req) => {
    const origin = req.headers.get("origin");
    const h = cors(origin);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...h, "content-type": "application/json" },
      });

    // A browser on any other origin is refused outright. Requests without Origin (curl, scripts) are allowed.
    if (origin !== null && origin !== deps.allowedOrigin) {
      return json(403, {
        error: "origin not allowed",
        usage: null,
        providerCalled: false,
      });
    }
    const url = new URL(req.url);
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: h });
    }
    if (req.method === "GET" && url.pathname === "/health") {
      return json(200, { ok: true, model: deps.model, effort: deps.effort });
    }
    if (req.method !== "POST" || url.pathname !== "/investigate") {
      return json(404, {
        error: "not found",
        usage: null,
        providerCalled: false,
      });
    }
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) {
      return json(413, {
        error: `request larger than ${MAX_BODY} bytes`,
        usage: null,
        providerCalled: false,
      });
    }
    const raw = await req.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY) {
      return json(413, {
        error: `request larger than ${MAX_BODY} bytes`,
        usage: null,
        providerCalled: false,
      });
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, {
        error: "body is not JSON",
        usage: null,
        providerCalled: false,
      });
    }
    const parsed = parseRequest(body);
    if (typeof parsed === "string") {
      return json(400, { error: parsed, usage: null, providerCalled: false });
    }

    const started = now();
    const record: Record<string, unknown> = {
      time: new Date().toISOString(),
      arm: parsed.arm,
      mode: parsed.mode,
      followUp: parsed.followUpEvidence !== undefined,
      evidenceSha256: await sha256(
        parsed.evidence + (parsed.followUpEvidence ?? ""),
      ),
      evidenceChars: parsed.evidence.length +
        (parsed.followUpEvidence?.length ?? 0),
    };

    if (parsed.mode === "mock") {
      const answer = mockAnswer(parsed);
      const usage = mockUsage(parsed, answer);
      const latencyMs = Math.round(now() - started);
      await deps.log({
        ...record,
        provider: "mock",
        model: "mock",
        estimated: true,
        usage,
        latencyMs,
        status: "ok",
      });
      return json(200, {
        answer,
        usage,
        estimated: true,
        provider: "mock",
        model: "mock",
        latencyMs,
        fallbackRan: false,
        stopReason: "end_turn",
      });
    }

    let result: LiveResult;
    try {
      result = await deps.live(parsed);
    } catch (e) {
      const latencyMs = Math.round(now() - started);
      const noCred = e instanceof NoCredentialError;
      const error = noCred
        ? "live mode needs a credential on the ai-proxy host (ant auth login, or set ANTHROPIC_API_KEY)"
        : `provider error: ${(e as Error).message ?? "unknown"}`;
      await deps.log({
        ...record,
        provider: "anthropic",
        model: deps.model,
        effort: deps.effort,
        latencyMs,
        status: noCred ? "no_credential" : "error",
        error,
      });
      // No credential: no provider request was made. Other errors: usage unknown, the provider may have been called.
      return json(noCred ? 503 : 502, {
        error,
        usage: null,
        providerCalled: !noCred,
      });
    }
    const latencyMs = Math.round(now() - started);
    const base = {
      ...record,
      provider: "anthropic",
      model: result.model,
      effort: deps.effort,
      estimated: false,
      usage: result.usage,
      latencyMs,
      fallbackRan: result.fallbackRan,
      stopReason: result.stopReason,
    };
    if (result.stopReason === "refusal" || !result.answer) {
      const error = result.stopReason === "refusal"
        ? "the model declined the request"
        : `no parseable answer (stop_reason ${result.stopReason})`;
      await deps.log({ ...base, status: "error", error });
      return json(502, { error, usage: result.usage, providerCalled: true });
    }
    await deps.log({ ...base, status: "ok" });
    return json(200, {
      answer: result.answer,
      usage: result.usage,
      estimated: false,
      provider: "anthropic",
      model: result.model,
      effort: deps.effort,
      latencyMs,
      fallbackRan: result.fallbackRan,
      stopReason: result.stopReason,
    });
  };
}
