import { DataSourceJsonData } from '@grafana/data';
import { DataQuery } from '@grafana/schema';

/** The API contract is docs/DATASOURCE.md; the server side is proxy/events.ts. */
export type Metric = 'count' | 'rate' | 'errors' | 'errorRatio' | 'avgMs' | 'p50Ms' | 'p95Ms' | 'maxMs';
export type GroupBy = 'none' | 'endpoint' | 'method' | 'route' | 'status';
export type QueryType = 'series' | 'requests' | 'live';

export interface TasksQuery extends DataQuery {
  queryType?: QueryType;
  /** Template variables are allowed in these three. Empty means no filter. */
  methods?: string[];
  routes?: string[];
  status?: string;
  minMs?: number;
  /** series */
  metric?: Metric;
  groupBy?: GroupBy;
  minStepSec?: number;
  /** requests */
  limit?: number;
  order?: 'newest' | 'slowest';
  /** live */
  historySec?: number;
}

export const DEFAULT_QUERY = {
  queryType: 'series',
  metric: 'rate',
  groupBy: 'endpoint',
  minStepSec: 5,
  limit: 200,
  order: 'newest',
  historySec: 300,
} as const satisfies Partial<TasksQuery>;

export type VariableKind = 'route' | 'method';
export interface TasksVariableQuery extends DataQuery {
  kind?: VariableKind;
}

export type TasksOptions = DataSourceJsonData;

export interface RequestEvent {
  seq: number;
  time: number;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  injected: boolean;
}

export interface SeriesResponse {
  since: number;
  times: number[];
  series: Array<{ labels: Record<string, string>; values: Array<number | null> }>;
}

export interface RequestsResponse {
  since: number;
  matched: number;
  rows: RequestEvent[];
}

export interface EndpointsResponse {
  endpoints: Array<{ method: string; route: string; count: number }>;
}

/** Carried in `frame.meta.custom` of a live query, for panels that show the state of the stream. */
export interface LiveMeta {
  connection: 'live' | 'reconnecting';
  /** Server clock minus browser clock, so "the last minute" means the server's last minute. */
  clockOffsetMs: number;
  /** Every matching request since this time is in the frame. Before it, some may be missing. */
  since: number;
  /** Events the server could not deliver: the client was too slow, or the history no longer had them. */
  dropped: number;
}
