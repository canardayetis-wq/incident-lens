import { DataFrame, FieldType } from '@grafana/data';
import { Grouped, Point, StepInfo } from './types';

export function endpointKey(labels: Record<string, string> | undefined): string | null {
  if (!labels || !labels.method || !labels.route) {
    return null;
  }
  return `${labels.method} ${labels.route}`;
}

/** Points with an equal timestamp become one: p95 takes the maximum, rates are summed. */
function mergeByTime(pts: Point[], refId: string): Point[] {
  const useMax = refId.startsWith('p95');
  const out: Point[] = [];
  for (const p of [...pts].sort((a, b) => a.t - b.t)) {
    const last = out[out.length - 1];
    if (last && last.t === p.t) {
      last.v = useMax ? Math.max(last.v, p.v) : last.v + p.v;
    } else {
      out.push({ t: p.t, v: p.v });
    }
  }
  return out;
}

export function groupFrames(series: DataFrame[]): Grouped {
  const out: Grouped = {};
  for (const frame of series) {
    const refId = frame.refId;
    if (!refId) {
      continue;
    }
    const timeField = frame.fields.find((f) => f.type === FieldType.time);
    if (!timeField) {
      continue;
    }
    for (const field of frame.fields) {
      if (field.type !== FieldType.number) {
        continue;
      }
      const key = endpointKey(field.labels);
      if (!key) {
        continue;
      }
      const pts: Point[] = [];
      const n = Math.min(field.values.length, timeField.values.length);
      for (let i = 0; i < n; i++) {
        const t = Number(timeField.values[i]);
        const raw = field.values[i];
        if (raw === null || raw === undefined) {
          continue;
        }
        const v = Number(raw);
        if (Number.isNaN(v) || Number.isNaN(t)) {
          continue;
        }
        pts.push({ t, v });
      }
      const existing = out[key]?.[refId] ?? [];
      const merged = mergeByTime(existing.concat(pts), refId);
      out[key] = { ...out[key], [refId]: merged };
    }
  }
  return out;
}

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };

/** "Step: 15s" or "Step: 1m" in a Prometheus executedQueryString, in ms. */
function executedStepMs(frame: DataFrame): number | null {
  const m = /^\s*Step:\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)\b/im.exec(frame.meta?.executedQueryString ?? '');
  return m ? Number(m[1]) * UNIT_MS[m[2].toLowerCase()] : null;
}

const smallest = (xs: number[]): number | null => (xs.length ? Math.min(...xs) : null);

/**
 * The query step and where it comes from, in order of trust: the time field's `config.interval`
 * (frame), `Step:` in the executed query (executed), Grafana's request interval (request, equal or
 * smaller than the executed step), and finally the smallest gap between samples (inferred). Only the
 * first three are trusted: a gap-based step cannot reveal missing samples.
 */
export function stepInfo(series: DataFrame[], requestIntervalMs?: number): StepInfo {
  const frameSteps = series.flatMap((f) => {
    const i = f.fields.find((x) => x.type === FieldType.time)?.config?.interval;
    return typeof i === 'number' && i > 0 ? [i] : [];
  });
  const frame = smallest(frameSteps);
  if (frame !== null) {
    return { ms: frame, source: 'frame' };
  }
  const executed = smallest(series.flatMap((f) => executedStepMs(f) ?? []));
  if (executed !== null) {
    return { ms: executed, source: 'executed' };
  }
  if (typeof requestIntervalMs === 'number' && requestIntervalMs > 0) {
    return { ms: requestIntervalMs, source: 'request' };
  }
  const gaps: number[] = [];
  for (const f of series) {
    const time = f.fields.find((x) => x.type === FieldType.time);
    for (let i = 1; i < (time?.values.length ?? 0); i++) {
      const d = Number(time!.values[i]) - Number(time!.values[i - 1]);
      if (d > 0) {
        gaps.push(d);
      }
    }
  }
  const inferred = smallest(gaps);
  return inferred !== null ? { ms: inferred, source: 'inferred' } : { ms: null, source: 'unknown' };
}

/** Expected samples in [from, to] at the given step. */
export function expectedPoints(from: number, to: number, stepMs: number | null): number | undefined {
  if (!stepMs || to <= from) {
    return undefined;
  }
  return Math.floor((to - from) / stepMs) + 1;
}
