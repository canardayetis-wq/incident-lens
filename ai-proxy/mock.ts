// Can Arda Yetiş — deterministic MOCK provider for tests and demos without a credential.
// It reads only the BREACH lines. Its token counts are estimates (characters / 4), never provider usage.
import {
  type Answer,
  type InvestigateRequest,
  SYSTEM_PROMPT,
  userMessage,
} from "./schema.ts";

interface Line {
  id: string;
  endpoint: string;
  metric: string;
  window: string;
  from: string;
  to: string;
  value: string;
  breach: boolean;
}

const LINE =
  /^(E\d+) \| ([^|]+) \| (\w+) \| (current|previous|detail) (\S+)\.\.(\S+) \| ([^|]+)\|(.*)$/;

export function parseLines(text: string): Line[] {
  return text.split("\n").flatMap((l) => {
    const m = l.match(LINE);
    return m
      ? [{
        id: m[1],
        endpoint: m[2].trim(),
        metric: m[3],
        window: m[4],
        from: m[5],
        to: m[6],
        value: m[7].trim(),
        breach: m[8].includes("BREACH"),
      }]
      : [];
  });
}

export function mockAnswer(req: InvestigateRequest): Answer {
  const lines = parseLines(`${req.evidence}\n${req.followUpEvidence ?? ""}`);
  const breaches = lines.filter((l) => l.breach && l.window !== "previous");
  const keys = [...new Set(breaches.map((l) => `${l.endpoint}|${l.metric}`))];
  const findings = keys.map((k) => {
    const [endpoint, metric] = k.split("|");
    const own = breaches.filter((l) =>
      l.endpoint === endpoint && l.metric === metric
    );
    // Prefer the detail range (onset to end); fall back to the whole current window.
    const range = own.find((l) => l.window === "detail") ?? own[0];
    return {
      endpoint,
      metric: metric as Answer["findings"][0]["metric"],
      from: range.from,
      to: range.to,
      claim: `${metric} breached its threshold on ${endpoint}: ${range.value}.`,
      evidence_ids: own.map((l) => l.id),
    };
  });
  const hasGaps = /^gap \|/m.test(req.evidence);
  const verdict = findings.length
    ? "incident"
    : lines.length === 0 || hasGaps
    ? "insufficient_evidence"
    : "no_incident";
  // Ask once for the samples of the first detail range, so the follow-up path can be demonstrated.
  const detail = breaches.find((l) => l.window === "detail");
  const follow_up = !req.followUpEvidence && detail
    ? {
      endpoint: detail.endpoint,
      metric: detail.metric as Answer["findings"][0]["metric"],
      from: detail.from,
      to: detail.to,
      reason: "MOCK: confirm the onset sample by sample",
    }
    : null;
  return { verdict, findings, follow_up };
}

export const estimateTokens = (chars: number) => Math.ceil(chars / 4);

export function mockUsage(req: InvestigateRequest, answer: Answer) {
  return {
    input_tokens: estimateTokens(
      SYSTEM_PROMPT.length + userMessage(req).length,
    ),
    output_tokens: estimateTokens(JSON.stringify(answer).length),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
}
