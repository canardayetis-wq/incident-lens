/** Stage 3 evidence contract. See docs/EVIDENCE.md; change it there first. */

import type { StepSource } from '../analysis/types';

export type Arm = 'raw' | 'summary' | 'selected';
export type EvidenceMetric = 'traffic' | 'errorRatio' | 'p95';
export const EVIDENCE_METRICS: EvidenceMetric[] = ['traffic', 'errorRatio', 'p95'];

export interface EvidenceItem {
  id: string;
  endpoint: string;
  metric: EvidenceMetric;
  window: 'current' | 'previous' | 'detail';
  /** ms epoch, the real time range the value describes (previous windows are shifted back). */
  from: number;
  to: number;
  stat: 'mean' | 'ratio' | 'max' | 'sample';
  /** From Grafana: req/s, err/s, ratio 0–1 or ms. For a raw series, the mean of its samples. */
  value: number;
  unit: 'req/s' | 'err/s' | 'ratio' | 'ms';
  points: number;
  applicable: number;
  threshold?: number;
  breach?: boolean;
  /** Raw arm only: the series refId and its samples as [ms epoch, value]. */
  series?: string;
  samples?: Array<[number, number]>;
}

/** A metric that cannot be cited, with the reason. */
export interface Gap {
  endpoint: string;
  metric: EvidenceMetric | 'baseline';
  window: 'current' | 'previous';
  reason: string;
}

export interface Thresholds {
  errorRatio: number;
  p95Ms: number;
  trafficChange: number;
}

export interface EvidenceDoc {
  arm: Arm;
  from: number;
  to: number;
  stepMs: number;
  /** Where the step came from (frame, executed, request, inferred, unknown). */
  stepSource?: StepSource;
  thresholds: Thresholds;
  endpoints: string[];
  items: EvidenceItem[];
  gaps: Gap[];
  text: string;
}

export interface ModelFinding {
  endpoint: string;
  metric: string;
  from: string;
  to: string;
  claim: string;
  evidence_ids: string[];
}

export interface FollowUpRequest {
  endpoint: string;
  metric: string;
  from: string;
  to: string;
  reason: string;
}

export interface ModelAnswer {
  verdict: 'incident' | 'no_incident' | 'insufficient_evidence';
  findings: ModelFinding[];
  follow_up: FollowUpRequest | null;
}

export interface CheckedFinding extends ModelFinding {
  status: 'accepted' | 'rejected';
  reason?: string;
  cited: EvidenceItem[];
  /** Cited current/detail items of the finding's endpoint and metric that cover its range, or raw items with samples inside it (empty if rejected earlier). */
  support: EvidenceItem[];
  /** Cited previous-window items, used only for comparisons. */
  baseline: EvidenceItem[];
  /** Raw request series cited as the denominator of a raw error series (error-ratio findings only). */
  denominator: EvidenceItem[];
  /** Numbers in the claim that no support or baseline value backs; any makes the finding rejected. */
  unsupportedNumbers: string[];
  range: { from: number; to: number } | null;
}

export type VerdictState = 'incident' | 'no_incident' | 'insufficient_evidence' | 'unsupported_verdict';

export interface CheckedAnswer {
  verdict: ModelAnswer['verdict'];
  verdictState: VerdictState;
  findings: CheckedFinding[];
  accepted: number;
  rejected: number;
  unsupportedNumbers: number;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** What the ai-proxy returns for one call. */
export interface ProxyResult {
  answer: ModelAnswer;
  usage: Usage;
  estimated: boolean;
  /** anthropic: the ai-proxy's API call; claude-code: the stage 4 CLI benchmark (bench/); webllm: the in-browser model; mock: estimates. */
  provider: 'anthropic' | 'claude-code' | 'webllm' | 'mock';
  model: string;
  effort?: string;
  latencyMs: number;
  fallbackRan: boolean;
  stopReason?: string | null;
  /** In-browser model only: the runtime's own speed figures for this call. */
  runtime?: {
    prefillTokensPerS?: number;
    decodeTokensPerS?: number;
    timeToFirstTokenS?: number;
    e2eLatencyS?: number;
  };
}

export interface TokenTotals {
  calls: number;
  input: number;
  output: number;
  total: number;
  estimated: boolean;
  latencyMs: number;
  fallbackRan: boolean;
  /** Calls with unknown usage that may have reached the provider. */
  unresolvedCalls: number;
  /** Status complete and no unresolved call. Only complete runs are scored. */
  complete: boolean;
}
