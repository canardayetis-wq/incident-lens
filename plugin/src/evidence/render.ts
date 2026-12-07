import { EvidenceDoc, EvidenceItem, Gap } from './types';

export const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const sig = (v: number) => String(Number(v.toPrecision(3)));

/** A value in its unit, as the model and the user see it. */
export function fmtValue(v: number, unit: EvidenceItem['unit']): string {
  switch (unit) {
    case 'ratio':
      return v.toFixed(3);
    case 'ms':
      return `${Math.round(v)} ms`;
    default:
      return `${sig(v)} ${unit}`;
  }
}

function thresholdText(i: EvidenceItem): string {
  if (i.threshold === undefined) {
    return '';
  }
  const t =
    i.metric === 'traffic' ? `change ±${Math.round(i.threshold * 100)}% vs previous` : fmtValue(i.threshold, i.unit);
  return ` | threshold ${t}${i.breach ? ' BREACH' : ''}`;
}

/**
 * The statistic's label. An aggregated error ratio (Σerr/Σreq) says which range it covers, so the model cannot
 * mistake it for a maximum: a current or previous item covers its whole window, a detail item a sub-range.
 */
export function statLabel(i: EvidenceItem): string {
  if (i.metric === 'errorRatio' && i.stat === 'ratio') {
    return i.window === 'detail' ? 'interval error ratio' : 'whole-window error ratio';
  }
  return i.stat;
}

export function renderItem(i: EvidenceItem): string {
  const head = `${i.id} | ${i.endpoint} | ${i.metric} | ${i.window} ${iso(i.from)}..${iso(i.to)}`;
  if (i.samples) {
    const s = i.samples.map(([t, v]) => `${clock(t)}=${sig(v)}`).join(' ');
    return `${head} | series ${i.series} ${i.unit} | n=${i.points}/${i.applicable} | ${s}`;
  }
  return `${head} | ${statLabel(i)} ${fmtValue(i.value, i.unit)} | n=${i.points}/${i.applicable}${thresholdText(i)}`;
}

export function renderGap(g: Gap): string {
  return `gap | ${g.endpoint} | ${g.metric} | ${g.window} | ${g.reason}`;
}

/** The evidence text sent to the model. It does not name the arm. */
export function renderDoc(doc: EvidenceDoc): string {
  const t = doc.thresholds;
  return [
    `window ${iso(doc.from)}..${iso(doc.to)}, step ${Math.round(doc.stepMs / 1000)}s${doc.stepSource ? ` (${doc.stepSource})` : ''}`,
    `thresholds: errorRatio ${t.errorRatio}, p95 ${t.p95Ms} ms, traffic change ±${Math.round(t.trafficChange * 100)}% vs the previous window of equal length`,
    `endpoints: ${doc.endpoints.join(', ')}`,
    'evidence:',
    ...doc.items.map(renderItem),
    'gaps (not citable):',
    ...(doc.gaps.length ? doc.gaps.map(renderGap) : ['none']),
  ].join('\n');
}
