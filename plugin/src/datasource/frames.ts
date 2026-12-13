import {
  DataFrame,
  DataFrameType,
  FieldConfig,
  FieldType,
  QueryResultMetaNotice,
  createDataFrame,
} from '@grafana/data';
import { GroupBy, LiveMeta, Metric, RequestEvent, RequestsResponse, SeriesResponse } from './types';
import { LiveState } from './stream';

export const METRICS: Array<{ value: Metric; label: string; description: string; unit: string }> = [
  { value: 'rate', label: 'Requests/s', description: 'Requests per second', unit: 'reqps' },
  { value: 'count', label: 'Requests', description: 'Requests in each step', unit: 'short' },
  { value: 'errors', label: 'Errors', description: '5xx answers in each step', unit: 'short' },
  { value: 'errorRatio', label: 'Error ratio', description: '5xx answers ÷ all answers', unit: 'percentunit' },
  { value: 'avgMs', label: 'Mean duration', description: 'Mean request duration', unit: 'ms' },
  { value: 'p50Ms', label: 'p50 duration', description: 'Half of the requests were faster', unit: 'ms' },
  { value: 'p95Ms', label: 'p95 duration', description: '95% of the requests were faster', unit: 'ms' },
  { value: 'maxMs', label: 'Max duration', description: 'Slowest request', unit: 'ms' },
];

const metricInfo = (metric: Metric) => METRICS.find((m) => m.value === metric) ?? METRICS[0];

/** The history is in the server's memory. A range that begins before it is not a range without requests. */
function historyNotice(since: number, from: number, format: (ms: number) => string): QueryResultMetaNotice[] {
  return since > from
    ? [{ severity: 'info', text: `The request history starts at ${format(since)}. Earlier requests are not known.` }]
    : [];
}

export interface FrameContext {
  refId: string;
  from: number;
  format: (ms: number) => string;
}

export function seriesFrame(res: SeriesResponse, metric: Metric, groupBy: GroupBy, ctx: FrameContext): DataFrame {
  const { label, unit } = metricInfo(metric);
  const config: FieldConfig = { unit, min: 0, ...(metric === 'errorRatio' ? { max: 1 } : {}) };
  return createDataFrame({
    refId: ctx.refId,
    meta: {
      type: DataFrameType.TimeSeriesWide,
      preferredVisualisationType: 'graph',
      notices: historyNotice(res.since, ctx.from, ctx.format),
    },
    fields: [
      { name: 'time', type: FieldType.time, values: res.times },
      ...res.series.map((s) => ({
        name: metric,
        type: FieldType.number,
        labels: s.labels,
        values: s.values,
        config: { ...config, displayNameFromDS: groupBy === 'none' ? label : Object.values(s.labels).join(' ') },
      })),
    ],
  });
}

function eventFields(events: RequestEvent[]) {
  return [
    { name: 'time', type: FieldType.time, values: events.map((e) => e.time) },
    { name: 'method', type: FieldType.string, values: events.map((e) => e.method) },
    { name: 'route', type: FieldType.string, values: events.map((e) => e.route) },
    { name: 'status', type: FieldType.number, values: events.map((e) => e.status), config: { unit: 'none' } },
    { name: 'durationMs', type: FieldType.number, values: events.map((e) => e.durationMs), config: { unit: 'ms' } },
    { name: 'injected', type: FieldType.boolean, values: events.map((e) => e.injected) },
  ];
}

export function requestsFrame(res: RequestsResponse, ctx: FrameContext): DataFrame {
  const notices = historyNotice(res.since, ctx.from, ctx.format);
  if (res.matched > res.rows.length) {
    notices.push({ severity: 'info', text: `Showing ${res.rows.length} of ${res.matched} matching requests.` });
  }
  return createDataFrame({
    refId: ctx.refId,
    meta: { preferredVisualisationType: 'table', notices },
    fields: eventFields(res.rows),
  });
}

export function liveFrame(state: LiveState, refId: string): DataFrame {
  const notices: QueryResultMetaNotice[] = [];
  if (state.problem) {
    notices.push({ severity: 'warning', text: state.problem });
  }
  if (state.dropped > 0) {
    notices.push({ severity: 'warning', text: `${state.dropped} events were too many or too old to be delivered.` });
  }
  const live: LiveMeta = {
    connection: state.connection,
    clockOffsetMs: state.clockOffsetMs,
    since: state.since,
    dropped: state.dropped,
  };
  return createDataFrame({
    refId,
    meta: { preferredVisualisationType: 'table', notices, custom: { live } },
    fields: eventFields(state.events),
  });
}
