/**
 * The fixed instructions and answer schema, for the in-browser model (docs/EVIDENCE.md).
 * Identical to ai-proxy/schema.ts (SYSTEM_PROMPT, userMessage) and to the answer schema the
 * Claude Code benchmark sends (bench/claude.ts, ANSWER_JSON_SCHEMA); bench/runner_test.ts checks this.
 * Nothing here is secret: the browser mode has no credential.
 */
import { ModelAnswer } from './types';

export const SYSTEM_PROMPT =
  'You investigate incidents in an HTTP API from monitoring evidence that a Grafana panel selected.\n\nThe evidence lists one item per line: an ID (E1, E2, ...), the endpoint, the metric (traffic in req/s, errorRatio as a fraction of requests, p95 latency in ms), the window and its UTC time range, the value, how many samples back it (n=points/expected), and, where one applies, the threshold and BREACH when it is exceeded. "previous" items describe the window of equal length just before the current one. "detail" items describe a sub-range or single samples. Some items list raw samples as time=value. The value\'s label says what it is: "whole-window error ratio" is all errors divided by all requests over the item\'s whole window; "interval error ratio" is the same over a detail sub-range; "mean" is an average; "max" is a measured maximum; "sample" is one measurement. A whole-window or interval error ratio is an aggregate, not a peak. Lines starting with "gap" are not evidence: they say which metric could not be measured and why. They cannot be cited.\n\nAnswer with:\n- verdict: "incident" when cited evidence shows a threshold breach or a clear change against the previous window; "no_incident" when the cited evidence shows the endpoints within their thresholds; "insufficient_evidence" when gaps prevent a conclusion.\n- findings: one per affected endpoint and metric. Use the endpoint and metric exactly as written in the evidence. Give a time range (ISO 8601, UTC) that lies within the ranges of the items you cite, a short claim, and the IDs of the items that support it. Cite at least one item of the same endpoint and metric. Quote only numbers that appear in the cited items (a ratio may be given as a percentage), and describe each number as what its label says it is. Use "peak" or "maximum" (or "highest", "max") only for a number the cited items show as a measured maximum: a "max" value, or the largest of the cited samples in the stated range. Call an interval error ratio an interval error ratio, and give its time range next to it. When you quote a whole-window value in a claim, write "over the current window" next to it. Do not report endpoints that are within their thresholds as findings.\n- follow_up: null, unless per-sample data for one endpoint and metric over a sub-range of the current window would change your conclusion, for example to locate the onset. If the evidence for an affected endpoint and metric covers only the whole window, so that you cannot place the onset, and per-sample data over a sub-range could establish it, ask for that follow-up instead of reporting the whole window as the finding\'s range. You can ask once. When the message already contains follow-up evidence, give your final answer with follow_up null.';

/** JSON Schema of a model answer, as text (the runtime's grammar-constrained output takes a string). */
export const ANSWER_JSON_SCHEMA =
  '{"type":"object","properties":{"verdict":{"enum":["incident","no_incident","insufficient_evidence"]},"findings":{"type":"array","items":{"type":"object","properties":{"endpoint":{"type":"string"},"metric":{"enum":["traffic","errorRatio","p95"]},"from":{"type":"string"},"to":{"type":"string"},"claim":{"type":"string"},"evidence_ids":{"type":"array","items":{"type":"string"}}},"additionalProperties":false,"required":["endpoint","metric","from","to","claim","evidence_ids"]}},"follow_up":{"anyOf":[{"type":"object","properties":{"endpoint":{"type":"string"},"metric":{"enum":["traffic","errorRatio","p95"]},"from":{"type":"string"},"to":{"type":"string"},"reason":{"type":"string"}},"additionalProperties":false,"required":["endpoint","metric","from","to","reason"]},{"type":"null"}]}},"additionalProperties":false,"required":["verdict","findings","follow_up"]}';

export interface InstructionRequest {
  evidence: string;
  previousAnswer?: ModelAnswer;
  followUpEvidence?: string;
}

/** The user turn. A follow-up repeats the original evidence, the first answer and the new items in one message. */
export function userMessage(req: InstructionRequest): string {
  if (!req.followUpEvidence) {
    return `Evidence:\n${req.evidence}`;
  }
  return [
    `Evidence:\n${req.evidence}`,
    `Your first answer:\n${JSON.stringify(req.previousAnswer)}`,
    req.followUpEvidence,
    'Give your final answer.',
  ].join('\n\n');
}
