import { EMPTY, Observable, catchError, firstValueFrom, forkJoin, map, merge, of, timeout } from 'rxjs';
import {
  DataFrame,
  DataQueryError,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceApi,
  DataSourceInstanceSettings,
  LoadingState,
  MetricFindValue,
  ScopedVars,
  TestDataSourceResponse,
  dateTimeFormat,
} from '@grafana/data';
import { getBackendSrv, getTemplateSrv, isFetchError } from '@grafana/runtime';
import { FrameContext, METRICS, liveFrame, requestsFrame, seriesFrame } from './frames';
import { LiveState, liveEvents, toWebSocketUrl } from './stream';
import {
  DEFAULT_QUERY,
  EndpointsResponse,
  RequestsResponse,
  SeriesResponse,
  TasksOptions,
  TasksQuery,
  VariableKind,
} from './types';
import { TasksVariableSupport } from './variables';

/** The server's limit of points per series (proxy/events.ts, MAX_POINTS). */
const MAX_POINTS = 5_000;
const API = '/api/v1';

export class TasksEventsDataSource extends DataSourceApi<TasksQuery, TasksOptions> {
  private readonly url: string;

  constructor(settings: DataSourceInstanceSettings<TasksOptions>) {
    super(settings);
    // Grafana's data source proxy: same origin as the dashboard, and the real address stays on the server.
    this.url = settings.url ?? '';
    this.variables = new TasksVariableSupport(this);
  }

  getDefaultQuery(): Partial<TasksQuery> {
    return DEFAULT_QUERY;
  }

  getQueryDisplayText(query: TasksQuery): string {
    const q = { ...DEFAULT_QUERY, ...query };
    const filter = [...(q.methods ?? []), ...(q.routes ?? []), q.status].filter(Boolean).join(' ') || 'all requests';
    if (q.queryType === 'series') {
      return `${METRICS.find((m) => m.value === q.metric)?.label} by ${q.groupBy}: ${filter}`;
    }
    return `${q.queryType === 'live' ? 'Live stream' : 'Request table'}: ${filter}`;
  }

  /** One failing query reports its own error and leaves the others of the panel alone. */
  query(request: DataQueryRequest<TasksQuery>): Observable<DataQueryResponse> {
    const targets = request.targets.filter((t) => !t.hide).map((t) => ({ ...DEFAULT_QUERY, ...t }));
    const stored = targets.filter((t) => t.queryType !== 'live');
    const live = targets.filter((t) => t.queryType === 'live');
    if (targets.length === 0) {
      return of({ data: [] });
    }
    return merge(
      stored.length ? this.storedQueries(stored, request) : EMPTY,
      ...live.map((t) => this.liveQuery(t, request.scopedVars))
    );
  }

  private storedQueries(targets: TasksQuery[], request: DataQueryRequest<TasksQuery>): Observable<DataQueryResponse> {
    const results = targets.map((target) =>
      this.storedQuery(target, request).pipe(
        map((frame): { frame?: DataFrame; error?: DataQueryError } => ({ frame })),
        catchError((e) => of({ frame: undefined, error: { refId: target.refId, message: errorMessage(e) } }))
      )
    );
    return forkJoin(results).pipe(
      map((all) => {
        const errors = all.flatMap((r) => r.error ?? []);
        return {
          key: 'stored',
          data: all.flatMap((r) => r.frame ?? []),
          ...(errors.length ? { errors } : {}),
          state: errors.length ? LoadingState.Error : LoadingState.Done,
        };
      })
    );
  }

  private storedQuery(q: TasksQuery, request: DataQueryRequest<TasksQuery>): Observable<DataFrame> {
    const from = request.range.from.valueOf();
    const to = request.range.to.valueOf();
    const ctx: FrameContext = {
      refId: q.refId,
      from,
      format: (ms) => dateTimeFormat(ms, { timeZone: request.timezone }),
    };
    const params = { from, to, ...this.filterParams(q, request.scopedVars) };
    if (q.queryType === 'requests') {
      const { limit, order } = q;
      return this.get<RequestsResponse>('/requests', { ...params, limit, order }).pipe(
        map((res) => requestsFrame(expectList(res, 'rows'), ctx))
      );
    }
    const { metric = DEFAULT_QUERY.metric, groupBy = DEFAULT_QUERY.groupBy, minStepSec = 1 } = q;
    const step = Math.ceil(Math.max(request.intervalMs, minStepSec * 1000, 1000, (to - from) / MAX_POINTS));
    return this.get<SeriesResponse>('/series', { ...params, step, metric, groupBy }).pipe(
      map((res) => seriesFrame(expectList(res, 'series'), metric, groupBy, ctx))
    );
  }

  private liveQuery(q: TasksQuery, scopedVars: ScopedVars): Observable<DataQueryResponse> {
    const response = (state: LoadingState, data: DataFrame[], message?: string): DataQueryResponse => ({
      key: `live-${q.refId}`,
      data,
      state,
      ...(message ? { errors: [{ refId: q.refId, message }] } : {}),
    });
    return this.stream(q, scopedVars).pipe(
      map((s) =>
        // While an interrupted stream reconnects, the events so far stay and carry a notice.
        // A stream that never worked is an error.
        s.problem && s.since === 0
          ? response(LoadingState.Error, [], s.problem)
          : response(LoadingState.Streaming, [liveFrame(s, q.refId)])
      ),
      catchError((e) => of(response(LoadingState.Error, [], errorMessage(e))))
    );
  }

  private stream(q: TasksQuery, scopedVars: ScopedVars): Observable<LiveState> {
    return liveEvents(toWebSocketUrl(`${this.url}${API}/stream`), {
      ...this.filterParams(q, scopedVars),
      backfillSec: String(q.historySec ?? DEFAULT_QUERY.historySec),
    });
  }

  private filterParams(q: TasksQuery, scopedVars: ScopedVars): Record<string, string> {
    const replace = (s: string) => getTemplateSrv().replace(s, scopedVars, 'csv');
    // "*" is how a variable's "All" says "no filter", so endpoints that appear later are included.
    const list = (values: string[] = []) => {
      const all = values.flatMap((v) => replace(v).split(',')).map((v) => v.trim());
      return all.includes('*') ? '' : all.filter(Boolean).join(',');
    };
    const status = replace(q.status ?? '');
    const params = {
      method: list(q.methods),
      route: list(q.routes),
      status: status === 'all' || status === '*' ? '' : status,
      minMs: q.minMs ? String(q.minMs) : '',
    };
    return Object.fromEntries(Object.entries(params).filter(([, v]) => v !== ''));
  }

  /** The values of one label seen so far, for the editor and for dashboard variables. */
  async labelValues(kind: VariableKind): Promise<MetricFindValue[]> {
    const res = expectList(await firstValueFrom(this.get<EndpointsResponse>('/endpoints', {})), 'endpoints');
    const values = res.endpoints.map((e) => e[kind]);
    return [...new Set(values)].sort().map((text) => ({ text, value: text }));
  }

  /** "Save & test": the REST API and the WebSocket are separate paths, so both are tried. */
  async testDatasource(): Promise<TestDataSourceResponse> {
    let events: number;
    try {
      const health = await firstValueFrom(this.get<{ events: number }>('/health', {}));
      if (typeof health?.events !== 'number') {
        throw new Error(NOT_THE_API);
      }
      events = health.events;
    } catch (e) {
      return { status: 'error', message: errorMessage(e) };
    }
    try {
      const state = await firstValueFrom(this.stream({ refId: 'test', historySec: 0 }, {}).pipe(timeout(5_000)));
      if (state.problem) {
        throw new Error(state.problem);
      }
    } catch (e) {
      return { status: 'error', message: `The REST API works, but the live stream does not. ${errorMessage(e)}` };
    }
    return { status: 'success', message: `REST API and live stream work. ${events} requests in the history.` };
  }

  private get<T>(path: string, params: Record<string, unknown>): Observable<T> {
    // The panel shows the error itself, so Grafana's pop-up would repeat it.
    return getBackendSrv()
      .fetch<T>({ url: `${this.url}${API}${path}`, params, showErrorAlert: false })
      .pipe(map((res) => res.data));
  }
}

const NOT_THE_API = 'The address answers, but not as the Tasks events API. Check the URL of the data source.';

function expectList<T extends object>(res: T, key: keyof T): T {
  if (!res || !Array.isArray(res[key])) {
    throw new Error(NOT_THE_API);
  }
  return res;
}

export function errorMessage(e: unknown): string {
  if (isFetchError(e)) {
    if (e.status === 400 && e.data?.error) {
      return `The events API refused the query: ${e.data.error}`;
    }
    if (e.status === 404) {
      return NOT_THE_API;
    }
    if (e.status === 502 || e.status === 504 || e.status === 0) {
      return 'The events API cannot be reached. Check that the proxy service is running and that the URL is right.';
    }
    return `The events API answered with HTTP ${e.status}${e.statusText ? ` (${e.statusText})` : ''}.`;
  }
  return e instanceof Error ? e.message : 'The query failed for an unknown reason.';
}
