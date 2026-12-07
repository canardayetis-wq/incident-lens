import { Grouped } from '../analysis';
import { renderItem } from './render';
import { metricSeries } from './select';
import { EVIDENCE_METRICS, EvidenceDoc, EvidenceItem, EvidenceMetric, ModelAnswer } from './types';

export const MAX_FOLLOW_UP_SAMPLES = 60;

export type FollowUpDecision =
  | { status: 'none' }
  | { status: 'refused'; reason: string }
  | { status: 'accepted'; items: EvidenceItem[]; text: string };

const UNIT: Record<EvidenceMetric, EvidenceItem['unit']> = { traffic: 'req/s', errorRatio: 'ratio', p95: 'ms' };

/**
 * Decide on the model's follow-up request. At most one per investigation, only for a metric and
 * range the panel already holds and did not send. The new items are per-sample detail items with
 * IDs continuing the sequence. No new query is made.
 */
export function decideFollowUp(answer: ModelAnswer, doc: EvidenceDoc, grouped: Grouped, alreadyMade: boolean): FollowUpDecision {
  const f = answer.follow_up;
  if (!f) {
    return { status: 'none' };
  }
  const refuse = (reason: string): FollowUpDecision => ({ status: 'refused', reason });
  if (alreadyMade) {
    return refuse('a follow-up was already made');
  }
  if (!grouped[f.endpoint]) {
    return refuse(`unknown endpoint ${f.endpoint}`);
  }
  if (!EVIDENCE_METRICS.includes(f.metric as EvidenceMetric)) {
    return refuse(`unknown metric ${f.metric}`);
  }
  const metric = f.metric as EvidenceMetric;
  const from = Date.parse(f.from);
  const to = Date.parse(f.to);
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) {
    return refuse('invalid time range');
  }
  if (from < doc.from - doc.stepMs || to > doc.to + doc.stepMs) {
    return refuse('range outside the current window');
  }
  const sent = doc.items.some(
    (i) => i.endpoint === f.endpoint && i.metric === metric && i.window !== 'previous' && (i.samples || i.stat === 'sample') && i.from <= to && i.to >= from
  );
  if (sent) {
    return refuse('those samples were already sent');
  }
  const pts = metricSeries(grouped[f.endpoint], metric).filter((p) => p.t >= from && p.t <= to);
  if (pts.length === 0) {
    return refuse('no samples in that range');
  }
  if (pts.length > MAX_FOLLOW_UP_SAMPLES) {
    return refuse(`range too long (${pts.length} samples, limit ${MAX_FOLLOW_UP_SAMPLES})`);
  }
  const threshold = metric === 'errorRatio' ? doc.thresholds.errorRatio : metric === 'p95' ? doc.thresholds.p95Ms : undefined;
  const first = doc.items.length + 1;
  const items: EvidenceItem[] = pts.map((p, k) => ({
    id: `E${first + k}`,
    endpoint: f.endpoint,
    metric,
    window: 'detail',
    from: p.t,
    to: p.t,
    stat: 'sample',
    value: p.v,
    unit: UNIT[metric],
    points: 1,
    applicable: 1,
    ...(threshold !== undefined ? { threshold, breach: p.v >= threshold } : {}),
  }));
  return { status: 'accepted', items, text: ['follow-up evidence:', ...items.map(renderItem)].join('\n') };
}
