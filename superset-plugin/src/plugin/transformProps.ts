import {
  ChartProps,
  ensureIsArray,
  getColumnLabel,
  getMetricLabel,
  getXAxisLabel,
  QueryFormColumn,
} from '@superset-ui/core';
import { analyze, BucketRow, grainToMonths, grainToMs } from '../analysis';
import { IncidentLensChartProps, IncidentLensFormData } from '../types';

function toNumber(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

/** Superset returns temporal columns as ms numbers; strings are parsed as UTC. */
function toTime(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const s = /[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v.replace(' ', 'T')}Z`;
    return Date.parse(s);
  }
  return Number.NaN;
}

export default function transformProps(chartProps: ChartProps): IncidentLensChartProps {
  const { width, height, queriesData, hooks, filterState, emitCrossFilters } = chartProps;
  const raw = chartProps.rawFormData as IncidentLensFormData;
  const data = (queriesData?.[0]?.data ?? []) as Record<string, unknown>[];

  const threshold = toNumber(raw.error_threshold, 0.05);
  const minRequests = Math.max(1, Math.floor(toNumber(raw.min_requests, 5)));
  const timeLabel = getXAxisLabel(raw) ?? '';
  const groupby = ensureIsArray(raw.groupby) as QueryFormColumn[];
  const groupLabels = groupby.map(getColumnLabel);
  const requestsLabel = raw.requests_metric ? getMetricLabel(raw.requests_metric) : '';
  const errorsLabel = raw.errors_metric ? getMetricLabel(raw.errors_metric) : '';

  let problem: string | null = null;
  if (!timeLabel) problem = 'Choose a time column for the X-axis.';
  else if (!groupLabels.length) problem = 'Choose the endpoint column.';
  else if (!requestsLabel || !errorsLabel) problem = 'Choose the Requests and Errors metrics.';
  else if (!raw.time_grain_sqla)
    problem = 'Choose a time grain, for example 30 seconds, so that requests are counted per time bucket.';
  else if (data.length && !(timeLabel in data[0])) problem = `The result has no column "${timeLabel}".`;

  const rows: BucketRow[] = problem
    ? []
    : data.map(r => ({
        time: toTime(r[timeLabel]),
        endpoint: groupLabels.map(l => String(r[l] ?? '–')).join(' · '),
        requests: toNumber(r[requestsLabel], 0),
        errors: toNumber(r[errorsLabel], 0),
      }));

  const analysis = analyze(rows, {
    threshold,
    minRequests,
    stepMs: grainToMs(raw.time_grain_sqla),
    months: grainToMonths(raw.time_grain_sqla),
  });
  const only = groupby.length === 1 && typeof groupby[0] === 'string' ? (groupby[0] as string) : null;
  const rowLimit = toNumber(raw.row_limit, Number.NaN);

  return {
    width,
    height,
    analysis,
    threshold,
    minRequests,
    timeLabel,
    filterColumn: only,
    selected: ensureIsArray(filterState?.selectedValues).map(String),
    emitCrossFilters: Boolean(emitCrossFilters),
    setDataMask: hooks?.setDataMask ?? (() => {}),
    rowCount: data.length,
    rowLimit: Number.isFinite(rowLimit) ? rowLimit : null,
    problem,
  };
}
