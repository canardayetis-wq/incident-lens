import {
  CheckedAnswer,
  CheckedFinding,
  EVIDENCE_METRICS,
  EvidenceDoc,
  EvidenceItem,
  EvidenceMetric,
  ModelAnswer,
  ModelFinding,
} from './types';

const parse = (s: string): number | null => {
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
};

/**
 * Does the finding's range include the item's whole range (one step of tolerance at each edge)?
 * An aggregate describes only its own range as a whole (review S3-F4), so it can back a claim about
 * that range or a longer one, never about an arbitrary part of it. A single sample covers any range containing it.
 */
export function covers(range: { from: number; to: number }, item: EvidenceItem, stepMs: number): boolean {
  return range.from <= item.from + stepMs && range.to >= item.to - stepMs;
}

/**
 * Timestamped samples of the item inside the range, widened by `tolMs` on both sides: one query step for the
 * finding's own range, 0 (exact, inclusive bounds) for a range written in the claim.
 */
function samplesIn(
  item: EvidenceItem,
  range: { from: number; to: number } | null,
  stepMs: number,
  tolMs = stepMs
): Array<[number, number]> {
  return (item.samples ?? []).filter(([t]) => !range || (t >= range.from - tolMs && t <= range.to + tolMs));
}

type Range = { from: number; to: number };

/**
 * A value a claim may quote, in one written form: plain (a ratio as 0.723, req/s, ms, counts) or as a
 * percentage (72.3%, 31.9 pp, +3%). The sign is kept: only a signed change can be quoted with a minus (review S4-F1).
 */
export interface Quotable {
  v: number;
  pct: boolean;
  /** The size of a change without its direction: quotable as "fell by 25%", not with an explicit + or −. */
  abs?: true;
}
type Vals = Quotable[];
const plain = (out: Vals, v: number) => out.push({ v, pct: false });
const percent = (out: Vals, v: number) => out.push({ v, pct: true });
/** A value, and for a ratio also its percentage. */
const withPct = (out: Vals, v: number, ratio: boolean) => {
  plain(out, v);
  if (ratio) {
    percent(out, v * 100);
  }
};

/** Differences, ratios and percent changes between a value and a baseline value (signed and absolute). */
function changes(out: Vals, a: number, b: number, ratio: boolean) {
  const d = a - b;
  plain(out, d);
  out.push({ v: Math.abs(d), pct: false, abs: true });
  if (ratio) {
    percent(out, d * 100);
    out.push({ v: Math.abs(d) * 100, pct: true, abs: true });
  }
  if (b !== 0) {
    const r = a / b;
    plain(out, r);
    percent(out, (r - 1) * 100);
    out.push({ v: Math.abs(r - 1) * 100, pct: true, abs: true });
  }
}

/**
 * Values a claim may quote for the finding's range when the claim gives no times: the values and counts of
 * support items that cover the finding, the samples of a raw item inside the range, the support items'
 * thresholds, the baseline items, the changes between each covering support item and each baseline item,
 * and the finding's duration. A raw item's mean counts only when the item covers the finding.
 */
export function supportedValues(
  support: EvidenceItem[],
  baseline: EvidenceItem[],
  range: Range | null,
  stepMs = 0
): Vals {
  const out: Vals = [];
  const whole = support.filter((i) => !range || covers(range, i, stepMs));
  for (const i of whole) {
    withPct(out, i.value, i.unit === 'ratio');
    plain(out, i.points);
    plain(out, i.applicable);
  }
  for (const i of support) {
    if (i.threshold !== undefined) {
      withPct(out, i.threshold, true);
    }
    for (const [, v] of samplesIn(i, range, stepMs)) {
      withPct(out, v, i.unit === 'ratio');
    }
  }
  for (const b of baseline) {
    withPct(out, b.value, b.unit === 'ratio');
  }
  for (const a of whole) {
    for (const b of baseline) {
      changes(out, a.value, b.value, a.unit === 'ratio');
    }
  }
  if (range) {
    const secs = (range.to - range.from) / 1000;
    plain(out, secs);
    plain(out, secs / 60);
  }
  return out;
}

/** A number written in a claim: its signed value, whether it is a percentage, and where it stands. */
export interface WrittenNumber {
  text: string;
  value: number;
  pct: boolean;
  /** Written with an explicit + or −. */
  signed: boolean;
  start: number;
  end: number;
}

const ISO_RE = /\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g;
const HMS_RE = /\b(\d{1,2}):(\d{2})(?::(\d{2}))?Z?\b/g;
const blank = (m: string) => ' '.repeat(m.length);

/**
 * Numbers of a text, with times, evidence IDs, `p95` and HTTP status codes blanked out (positions are kept).
 * A minus counts as a sign only where it does not join two words or numbers ("0.5-1" is a range).
 * `%`, `pp`, `percent` and `percentage point(s)` mark a percentage.
 */
export function numbersIn(text: string): WrittenNumber[] {
  const clean = text
    .replace(ISO_RE, blank)
    .replace(HMS_RE, blank)
    .replace(/\bE\d+\b/g, blank)
    .replace(/\bp\d+\b/gi, blank)
    .replace(/\b(HTTP|status|code)\s*\d{3}\b/gi, blank)
    .replace(/\b[1-5]\d\d(s|xx)\b/gi, blank)
    .replace(/\b[1-5]xx\b/gi, blank);
  const out: WrittenNumber[] = [];
  const re = /(?<![\w.])([-−+]\s?)?(\d+(?:\.\d+)?)(?:\s*(%|pp\b|percent(?:age points?)?\b|per cent\b))?/gi;
  for (const m of clean.matchAll(re)) {
    const sign = m[1]?.trim();
    const n = Number(m[2]);
    out.push({
      text: m[0].trim(),
      value: sign === '-' || sign === '−' ? -n : n,
      pct: !!m[3],
      signed: !!sign,
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
    });
  }
  return out;
}

/**
 * Is the written number one of the values? Same form (plain or percentage), same sign (an explicit + or − needs a
 * signed value, not a change's size), and within 2% or the rounding of the decimals written.
 */
function matches(n: WrittenNumber, values: Vals): boolean {
  const digits = n.text.match(/\d+(?:\.(\d+))?/);
  const decimals = digits?.[1]?.length ?? 0;
  const tol = (c: number) => Math.max(0.02 * Math.abs(c), 0.5 * 10 ** -decimals);
  return values.some(
    (c) =>
      c.pct === n.pct &&
      !(n.signed && c.abs) &&
      Math.sign(n.value) * Math.sign(c.v) >= 0 &&
      Math.abs(n.value - c.v) <= tol(c.v)
  );
}

/** Numbers written in the claim that no value supports. Times, IDs and status codes are ignored. */
export function unsupportedNumbers(claim: string, values: Vals): string[] {
  return numbersIn(claim)
    .filter((m) => !matches(m, values))
    .map((m) => m.text);
}

/** Clauses of a claim: split at , ; : and sentence ends, and before while / whereas / but. */
export function claimClauses(claim: string): string[] {
  return claim
    .split(/(?:[;,:](?=\s)|\.(?=\s|$))\s*|\s+(?=(?:while|whereas|but)\b)/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

const WINDOW_RE =
  /\b(?:over|across|for|during|in|throughout)\s+(?:the\s+)?(?:(?:whole|entire|full|current|overall|investigated)\s+)*(?:window|range|period)\b|\bwindow[- ](?:average|mean|ratio|value|wide|total|max(?:imum)?)\b|\boverall\b/i;
const PEAK_RE = /\b(?:peak(?:s|ed|ing)?|max(?:imum)?|highest|top(?:s|ped)?|spiked?\s+to)\b/i;

/** A time range written in a clause, with its position. A single time is a range of one instant. */
export interface WrittenRange {
  from: number;
  to: number;
  start: number;
  end: number;
}

/** Times written in a clause (ISO, or HH:MM[:SS] on the window's UTC day) as ms epoch, with positions. */
function clauseTimes(clause: string, day: number): Array<{ t: number; start: number; end: number }> {
  const out: Array<{ t: number; start: number; end: number }> = [];
  for (const m of clause.matchAll(ISO_RE)) {
    const t = Date.parse(m[0].endsWith('Z') ? m[0] : `${m[0]}Z`);
    if (!Number.isNaN(t)) {
      out.push({ t, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
    }
  }
  const bare = clause.replace(ISO_RE, blank);
  for (const m of bare.matchAll(HMS_RE)) {
    const t = day + (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0)) * 1000;
    out.push({ t, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  return out.sort((x, y) => x.start - y.start);
}

/** Time ranges of a clause: "A to B", "A–B", "between A and B", "A until B"; any other time stands alone. */
export function clauseRanges(clause: string, day: number): WrittenRange[] {
  const ts = clauseTimes(clause, day);
  const out: WrittenRange[] = [];
  for (let k = 0; k < ts.length; k++) {
    const a = ts[k];
    const b = ts[k + 1];
    if (
      b &&
      /^\s*(?:to|and|until|till|through|thru|[-–—]|\.\.)\s*$/i.test(clause.slice(a.end, b.start)) &&
      b.t >= a.t
    ) {
      out.push({ from: a.t, to: b.t, start: a.start, end: b.end });
      k++;
    } else {
      out.push({ from: a.t, to: a.t, start: a.start, end: a.end });
    }
  }
  return out;
}

const dayOf = (doc: Pick<EvidenceDoc, 'from'>) => Math.floor(doc.from / 86_400_000) * 86_400_000;
const sameRange = (a: Range, b: Range, step: number) =>
  Math.abs(a.from - b.from) <= step && Math.abs(a.to - b.to) <= step;

/**
 * Does the clause attribute its numbers to the whole investigated window? Times written in the clause
 * decide: it is a window clause only if they include the window's start and end (±1 step). Only a clause
 * without times is judged by its words ("over the whole window", "window average", "overall").
 * "On average" says how a value was computed, not over which range, so it never names the window.
 */
export function isWindowClause(clause: string, doc: Pick<EvidenceDoc, 'from' | 'to' | 'stepMs'>): boolean {
  const ts = clauseTimes(clause, dayOf(doc)).map((x) => x.t);
  if (ts.length) {
    const near = (a: number, b: number) => Math.abs(a - b) <= doc.stepMs;
    return ts.some((t) => near(t, doc.from)) && ts.some((t) => near(t, doc.to));
  }
  return WINDOW_RE.test(clause);
}

export const isPeakClause = (clause: string) => PEAK_RE.test(clause);

/**
 * The number a clause's peak word refers to, as an index into the clause's numbers: the first number
 * after the first peak word, else the last number before it ("the 100% peak"). That number must be a
 * measured maximum (see unsupportedClaimNumbers).
 */
export function peakNumberIndex(clause: string): number | null {
  const m = PEAK_RE.exec(clause);
  if (!m) {
    return null;
  }
  const before = numbersIn(clause.slice(0, m.index)).length;
  const after = numbersIn(clause.slice(m.index + m[0].length)).length;
  return after ? before : before ? before - 1 : null;
}

const LINK_RE =
  /^\s*(?:during|over|from|between|in|for|across|throughout|at|by|within|until|since|on)\s+(?:the\s+)?(?:(?:whole|entire|full|current)\s+)?(?:window\s+|range\s+|period\s+)?$/i;

/**
 * The written range a number is attributed to (review S4-F2): the clause's only range, or with several
 * distinct ranges the one joined to the number by a preposition ("72.3% during …"), else the nearest by
 * position. A tie between distinct ranges is unresolved (`'unresolved'`), and the number is rejected.
 * `null` when the clause gives no times.
 */
export function attributedRange(
  clause: string,
  n: WrittenNumber,
  ranges: WrittenRange[],
  step: number
): WrittenRange | null | 'unresolved' {
  if (!ranges.length) {
    return null;
  }
  const distinct = ranges.filter((r, k) => ranges.findIndex((q) => sameRange(q, r, step)) === k);
  if (distinct.length === 1) {
    return distinct[0];
  }
  const dist = (r: WrittenRange) => (r.start >= n.end ? r.start - n.end : n.start >= r.end ? n.start - r.end : 0);
  const linked = (r: WrittenRange) => (r.start >= n.end && LINK_RE.test(clause.slice(n.end, r.start)) ? 0 : 1);
  const rank = (r: WrittenRange) => [linked(r), dist(r)];
  const sorted = [...ranges].sort((x, y) => linked(x) - linked(y) || dist(x) - dist(y));
  const [p, q] = sorted.map(rank);
  if (q && p[0] === q[0] && p[1] === q[1] && !sameRange(sorted[0], sorted[1], step)) {
    return 'unresolved';
  }
  return sorted[0];
}

/** err(t)/req(t) at timestamps present in both raw series (inside the range, or all when null), and Σerr/Σreq. */
export function alignedRatios(
  err: EvidenceItem,
  req: EvidenceItem,
  range: Range | null,
  stepMs: number,
  tolMs = stepMs
): { per: number[]; total: number | null } {
  const reqAt = new Map(samplesIn(req, range, stepMs, tolMs));
  const per: number[] = [];
  let se = 0;
  let sr = 0;
  for (const [t, e] of samplesIn(err, range, stepMs, tolMs)) {
    const r = reqAt.get(t);
    if (r === undefined) {
      continue;
    }
    se += e;
    sr += r;
    if (r > 0) {
      per.push(e / r);
    }
  }
  return { per, total: sr > 0 ? se / sr : null };
}

const isSampleItem = (i: EvidenceItem) => i.from === i.to;
const maxOf = (xs: number[]) => (xs.length ? [Math.max(...xs)] : []);
type Pair = { err: EvidenceItem; req: EvidenceItem };

/** What the finding's cited evidence offers for quoting, before a clause picks the range it is checked against. */
export interface ClauseEvidence {
  /** Quotable in every clause: thresholds, baseline values, counts of covering items, the finding's duration. */
  always: Vals;
  /** For a clause without times that is not a window clause: the finding's range. */
  interval: Vals;
  peakInterval: Vals;
  /** Values for an explicit range (the window, or a range written in the clause). */
  forRange: (r: Range) => Vals;
  peakForRange: (r: Range) => Vals;
}

function clauseEvidence(
  metric: EvidenceMetric,
  support: EvidenceItem[],
  baseline: EvidenceItem[],
  live: EvidenceItem[],
  pairs: Pair[],
  basePairs: Pair[],
  range: Range,
  doc: EvidenceDoc
): ClauseEvidence {
  const step = doc.stepMs;
  const always: Vals = [];
  for (const i of support) {
    if (i.threshold !== undefined) {
      withPct(always, i.threshold, true);
    }
  }
  const t = doc.thresholds;
  if (metric === 'errorRatio') {
    withPct(always, t.errorRatio, true);
  } else if (metric === 'p95') {
    plain(always, t.p95Ms);
  } else {
    withPct(always, t.trafficChange, true);
  }
  for (const b of baseline) {
    withPct(always, b.value, b.unit === 'ratio');
  }
  const baseRatios: number[] = [];
  for (const p of basePairs) {
    const r = alignedRatios(p.err, p.req, null, step).total;
    if (r !== null) {
      baseRatios.push(r);
      withPct(always, r, true);
    }
  }
  for (const i of support.filter((x) => covers(range, x, step))) {
    plain(always, i.points);
    plain(always, i.applicable);
  }
  const secs = (range.to - range.from) / 1000;
  plain(always, secs);
  plain(always, secs / 60);

  // A clause without times: the finding's range (unchanged from the S3-F4 rules).
  const interval = supportedValues(support, baseline, range, step);
  for (const p of pairs) {
    for (const [, v] of samplesIn(p.req, range, step)) {
      plain(interval, v);
    }
    const a = alignedRatios(p.err, p.req, range, step);
    for (const r of a.per) {
      withPct(interval, r, true);
    }
    if (a.total !== null) {
      withPct(interval, a.total, true);
      for (const b of baseRatios) {
        changes(interval, a.total, b, true);
      }
    }
  }
  const peakInterval: Vals = [];
  for (const i of support) {
    const isRatio = i.unit === 'ratio';
    if (i.stat === 'max' && covers(range, i, step)) {
      withPct(peakInterval, i.value, isRatio);
    }
    for (const m of maxOf(samplesIn(i, range, step).map(([, v]) => v))) {
      withPct(peakInterval, m, isRatio);
    }
  }
  const singles = support.filter(isSampleItem);
  for (const m of maxOf(singles.map((i) => i.value))) {
    withPct(
      peakInterval,
      m,
      singles.some((i) => i.unit === 'ratio')
    );
  }
  for (const p of pairs) {
    for (const r of maxOf(alignedRatios(p.err, p.req, range, step).per)) {
      withPct(peakInterval, r, true);
    }
  }

  // An explicit range: an aggregate counts only when its own range is that range (±1 step); samples,
  // single-sample items and aligned err/req pairs count only inside its written bounds, inclusive (review S4-F3).
  const within = (r: Range, at: number) => at >= r.from && at <= r.to;
  const forRange = (r: Range): Vals => {
    const out: Vals = [];
    for (const i of live) {
      if (!isSampleItem(i) && sameRange(i, r, step)) {
        withPct(out, i.value, i.unit === 'ratio');
        plain(out, i.points);
        plain(out, i.applicable);
        for (const b of baseline) {
          changes(out, i.value, b.value, i.unit === 'ratio');
        }
      }
      if (isSampleItem(i) && within(r, i.from)) {
        withPct(out, i.value, i.unit === 'ratio');
      }
      for (const [, v] of samplesIn(i, r, step, 0)) {
        withPct(out, v, i.unit === 'ratio');
      }
    }
    for (const p of pairs) {
      if (sameRange(p.req, r, step)) {
        plain(out, p.req.value);
      }
      for (const [, v] of samplesIn(p.req, r, step, 0)) {
        plain(out, v);
      }
      const a = alignedRatios(p.err, p.req, r, step, 0);
      for (const x of a.per) {
        withPct(out, x, true);
      }
      if (a.total !== null) {
        withPct(out, a.total, true);
        for (const b of baseRatios) {
          changes(out, a.total, b, true);
        }
      }
    }
    const s = (r.to - r.from) / 1000;
    plain(out, s);
    plain(out, s / 60);
    return out;
  };
  // A peak for an explicit range: the same bounds; a max aggregate still matches the range within ±1 step.
  const peakForRange = (r: Range): Vals => {
    const out: Vals = [];
    for (const i of live) {
      const isRatio = i.unit === 'ratio';
      if (i.stat === 'max' && !isSampleItem(i) && sameRange(i, r, step)) {
        withPct(out, i.value, isRatio);
      }
      for (const m of maxOf(samplesIn(i, r, step, 0).map(([, v]) => v))) {
        withPct(out, m, isRatio);
      }
    }
    const inR = live.filter((i) => isSampleItem(i) && within(r, i.from));
    for (const m of maxOf(inR.map((i) => i.value))) {
      withPct(
        out,
        m,
        inR.some((i) => i.unit === 'ratio')
      );
    }
    for (const p of pairs) {
      for (const x of maxOf(alignedRatios(p.err, p.req, r, step, 0).per)) {
        withPct(out, x, true);
      }
    }
    return out;
  };
  return { always, interval, peakInterval, forRange, peakForRange };
}

/**
 * Numbers of the claim that the range they are attributed to does not support (docs/EVIDENCE.md, Validation).
 * Per clause: a number is checked against the range written next to it, else the whole window when the clause
 * names it in words, else the finding's range. In a peak clause the peak value itself must be a measured maximum.
 */
export function unsupportedClaimNumbers(claim: string, v: ClauseEvidence, doc: EvidenceDoc): string[] {
  const bad: string[] = [];
  const windowRange = { from: doc.from, to: doc.to };
  for (const c of claimClauses(claim)) {
    const peak = isPeakClause(c);
    const ranges = clauseRanges(c, dayOf(doc));
    const target = peak ? peakNumberIndex(c) : null;
    numbersIn(c).forEach((m, k) => {
      const r = attributedRange(c, m, ranges, doc.stepMs);
      if (r === 'unresolved') {
        bad.push(m.text);
        return;
      }
      const own = r
        ? peak
          ? v.peakForRange(r)
          : v.forRange(r)
        : WINDOW_RE.test(c)
          ? peak
            ? v.peakForRange(windowRange)
            : v.forRange(windowRange)
          : peak
            ? v.peakInterval
            : v.interval;
      if (!matches(m, k === target ? own : [...v.always, ...own])) {
        bad.push(m.text);
      }
    });
  }
  return bad;
}

function check(f: ModelFinding, doc: EvidenceDoc, byId: Map<string, EvidenceItem>): CheckedFinding {
  const ids = Array.isArray(f.evidence_ids) ? f.evidence_ids : [];
  const cited = ids.map((id) => byId.get(id)).filter((i): i is EvidenceItem => !!i);
  const from = parse(f.from);
  const to = parse(f.to);
  const range = from !== null && to !== null && from <= to ? { from, to } : null;
  const base: CheckedFinding = {
    ...f,
    status: 'accepted',
    cited,
    support: [],
    baseline: [],
    denominator: [],
    unsupportedNumbers: [],
    range,
  };
  const reject = (reason: string): CheckedFinding => ({ ...base, status: 'rejected', reason });

  if (ids.length === 0) {
    return reject('no evidence cited');
  }
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length) {
    return reject(`cites ${unknown.join(', ')}, which was not sent`);
  }
  if (!doc.endpoints.includes(f.endpoint)) {
    return reject(`unknown endpoint ${f.endpoint}`);
  }
  if (!EVIDENCE_METRICS.includes(f.metric as EvidenceMetric)) {
    return reject(`unknown metric ${f.metric}`);
  }
  // A raw request series is the denominator of a raw error series of the same endpoint and window kind.
  const rawErr = (i: EvidenceItem) => i.endpoint === f.endpoint && i.metric === 'errorRatio' && !!i.samples?.length;
  const isDenominator = (i: EvidenceItem) =>
    f.metric === 'errorRatio' &&
    i.endpoint === f.endpoint &&
    i.metric === 'traffic' &&
    !!i.samples?.length &&
    cited.some((e) => rawErr(e) && (e.window === 'previous') === (i.window === 'previous'));
  const denominator = cited.filter(isDenominator);
  const wrong = cited.filter((i) => (i.endpoint !== f.endpoint || i.metric !== f.metric) && !denominator.includes(i));
  if (wrong.length) {
    return reject(
      `cites ${wrong.map((i) => `${i.id} (${i.endpoint} ${i.metric})`).join(', ')}, not ${f.endpoint} ${f.metric}`
    );
  }
  if (!range) {
    return reject('invalid time range');
  }
  const step = doc.stepMs;
  const own = cited.filter((i) => !denominator.includes(i));
  const baseline = own.filter((i) => i.window === 'previous');
  const live = own.filter((i) => i.window !== 'previous');
  if (live.length === 0) {
    return reject('no current evidence cited (a baseline alone cannot support a finding)');
  }
  // Support: items that cover the finding's range, or raw items with samples inside it (review S3-F4).
  const support = live.filter((i) => covers(range, i, step) || samplesIn(i, range, step).length > 0);
  const withSets = { ...base, support, baseline, denominator };
  const rej = (reason: string): CheckedFinding => ({ ...withSets, status: 'rejected', reason });
  if (support.length === 0) {
    const overlapping = live.some((i) => i.from <= range.to + step && i.to >= range.from - step);
    return rej(
      overlapping
        ? 'no cited evidence describes this interval (an aggregate supports only its whole range; cite samples or a detail item for a shorter one)'
        : 'time range outside the cited evidence'
    );
  }
  // Connected stretches of the support ranges: joined at gaps of at most 1.5 steps.
  const sorted = [...support].sort((x, y) => x.from - y.from);
  const stretches: Array<{ from: number; to: number }> = [];
  for (const i of sorted) {
    const last = stretches[stretches.length - 1];
    if (last && i.from - last.to <= 1.5 * step) {
      last.to = Math.max(last.to, i.to);
    } else {
      stretches.push({ from: i.from, to: i.to });
    }
  }
  if (!stretches.some((s) => range.from >= s.from - step && range.to <= s.to + step)) {
    const touched = stretches.filter((s) => s.from <= range.to + step && s.to >= range.from - step).length;
    return rej(touched > 1 ? 'time range spans disjoint cited ranges' : 'time range outside the cited evidence');
  }
  const pairsFor = (prev: boolean, errs: EvidenceItem[]) =>
    errs
      .filter((e) => rawErr(e) && (e.window === 'previous') === prev)
      .flatMap((err) => denominator.filter((d) => (d.window === 'previous') === prev).map((req) => ({ err, req })));
  const values = clauseEvidence(
    f.metric as EvidenceMetric,
    support,
    baseline,
    live,
    pairsFor(false, live),
    pairsFor(true, baseline),
    range,
    doc
  );
  const bad = unsupportedClaimNumbers(f.claim ?? '', values, doc);
  if (bad.length) {
    return {
      ...withSets,
      status: 'rejected',
      reason: `unsupported number(s): ${bad.join(', ')}`,
      unsupportedNumbers: bad,
    };
  }
  return withSets;
}

/** Check every finding against the evidence that was sent. Nothing unchecked reaches the user. */
export function validateAnswer(answer: ModelAnswer, doc: EvidenceDoc): CheckedAnswer {
  const byId = new Map(doc.items.map((i) => [i.id, i]));
  const findings = (answer.findings ?? []).map((f) => check(f, doc, byId));
  const accepted = findings.filter((f) => f.status === 'accepted').length;
  return {
    verdict: answer.verdict,
    verdictState: answer.verdict === 'incident' && accepted === 0 ? 'unsupported_verdict' : answer.verdict,
    findings,
    accepted,
    rejected: findings.length - accepted,
    // Every unsupported number rejects its finding; the total is kept for the evaluation.
    unsupportedNumbers: findings.reduce((s, f) => s + f.unsupportedNumbers.length, 0),
  };
}
