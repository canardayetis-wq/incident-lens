import { Subject, firstValueFrom, of, throwError, toArray } from 'rxjs';
import { DataQueryRequest, DataSourceInstanceSettings, LoadingState, dateTime } from '@grafana/data';
import { TasksEventsDataSource } from './datasource';
import { LiveState, liveEvents } from './stream';
import { TasksOptions, TasksQuery } from './types';

const fetch = jest.fn();
const variables: Record<string, string> = { $route: '/api/tasks,/health', $all: '*', $status: '5xx' };
jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: () => ({ fetch }),
  getTemplateSrv: () => ({ replace: (s: string) => variables[s] ?? s }),
}));
jest.mock('./stream', () => ({ ...jest.requireActual('./stream'), liveEvents: jest.fn() }));

const FROM = 1_700_000_000_000;
const ds = new TasksEventsDataSource({
  uid: 'tasks-events',
  url: '/api/datasources/proxy/uid/tasks-events',
} as DataSourceInstanceSettings<TasksOptions>);

const request = (targets: Array<Partial<TasksQuery>>, rangeMs = 300_000) =>
  ({
    targets: targets.map((t, i) => ({ refId: 'ABC'[i], ...t })),
    range: { from: dateTime(FROM), to: dateTime(FROM + rangeMs) },
    intervalMs: 1000,
    scopedVars: {},
    timezone: 'utc',
  }) as unknown as DataQueryRequest<TasksQuery>;
const answer = (targets: Array<Partial<TasksQuery>>, rangeMs?: number) =>
  firstValueFrom(ds.query(request(targets, rangeMs)));
const httpError = (status: number, data: object = {}) =>
  throwError(() => ({ status, statusText: 'x', data, config: { url: '' } }));
const SERIES = {
  since: FROM - 1,
  times: [FROM, FROM + 5000],
  series: [{ labels: { method: 'GET', route: '/health' }, values: [1, null] }],
};

beforeEach(() => fetch.mockReset());

describe('stored queries', () => {
  it('asks the API for the range, step and filters, with variables filled in', async () => {
    fetch.mockReturnValue(of({ data: SERIES }));
    await answer([{ queryType: 'series', metric: 'p95Ms', groupBy: 'route', routes: ['$route'], status: '$status' }]);
    expect(fetch.mock.calls[0][0]).toMatchObject({
      url: '/api/datasources/proxy/uid/tasks-events/api/v1/series',
      params: {
        from: FROM,
        to: FROM + 300_000,
        step: 5000,
        metric: 'p95Ms',
        groupBy: 'route',
        route: '/api/tasks,/health',
        status: '5xx',
      },
    });
  });

  it('sends no filter for "All", and a step that keeps a long range under the point limit', async () => {
    fetch.mockReturnValue(of({ data: SERIES }));
    await answer([{ routes: ['$all'], status: 'all' }], 30 * 86_400_000);
    const { params } = fetch.mock.calls[0][0];
    expect(params).not.toHaveProperty('route');
    expect(params).not.toHaveProperty('status');
    expect((30 * 86_400_000) / params.step).toBeLessThanOrEqual(5000);
  });

  it('turns series into one frame with labels, units and gaps', async () => {
    fetch.mockReturnValue(of({ data: SERIES }));
    const { data, state } = await answer([{ metric: 'rate' }]);
    const [, value] = data[0].fields;
    expect(state).toBe(LoadingState.Done);
    expect([...value.values]).toEqual([1, null]);
    expect(value.labels).toEqual({ method: 'GET', route: '/health' });
    expect(value.config).toMatchObject({ unit: 'reqps', displayNameFromDS: 'GET /health' });
    expect(data[0].meta.notices).toEqual([]);
  });

  it('turns requests into a table, and says what is missing', async () => {
    const row = { seq: 1, time: FROM, method: 'GET', route: '/health', status: 200, durationMs: 2, injected: false };
    fetch.mockReturnValue(of({ data: { since: FROM + 60_000, matched: 9, rows: [row] } }));
    const { data } = await answer([{ queryType: 'requests', limit: 1, order: 'slowest' }]);
    expect(fetch.mock.calls[0][0].params).toMatchObject({ limit: 1, order: 'slowest' });
    expect(data[0].fields.map((f: { name: string }) => f.name)).toEqual([
      'time',
      'method',
      'route',
      'status',
      'durationMs',
      'injected',
    ]);
    expect(data[0].meta.notices.map((n: { text: string }) => n.text)).toEqual([
      expect.stringMatching(/history starts at 2023-11-14 22:14:20/),
      'Showing 1 of 9 matching requests.',
    ]);
  });

  it('keeps the good query when another one fails', async () => {
    fetch.mockReturnValueOnce(of({ data: SERIES }));
    fetch.mockReturnValueOnce(httpError(400, { error: 'errorRatio needs every status' }));
    const { data, errors, state } = await answer([{}, { metric: 'errorRatio', groupBy: 'status' }]);
    expect(data).toHaveLength(1);
    expect(state).toBe(LoadingState.Error);
    expect(errors).toEqual([
      { refId: 'B', message: 'The events API refused the query: errorRatio needs every status' },
    ]);
  });

  it.each([
    [502, /cannot be reached/],
    [404, /not as the Tasks events API/],
    [500, /HTTP 500/],
  ])('explains HTTP %d', async (status, message) => {
    fetch.mockReturnValue(httpError(status));
    expect((await answer([{}])).errors?.[0].message).toMatch(message);
  });

  it('explains an address that answers with something else', async () => {
    fetch.mockReturnValue(of({ data: '<html>' }));
    expect((await answer([{}])).errors?.[0].message).toMatch(/not as the Tasks events API/);
  });

  it('skips hidden queries', async () => {
    expect(await answer([{ hide: true }])).toEqual({ data: [] });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('live queries', () => {
  const base: LiveState = { events: [], connection: 'live', clockOffsetMs: 5, since: 1, dropped: 0 };

  it('streams frames that carry the state of the connection', async () => {
    const states = new Subject<LiveState>();
    jest.mocked(liveEvents).mockReturnValue(states);
    const all = firstValueFrom(
      ds.query(request([{ queryType: 'live', routes: ['$route'], historySec: 30 }])).pipe(toArray())
    );
    states.next(base);
    states.next({ ...base, connection: 'reconnecting', problem: 'Interrupted.' });
    states.complete();
    const [first, second] = await all;
    expect(liveEvents).toHaveBeenCalledWith('ws://localhost/api/datasources/proxy/uid/tasks-events/api/v1/stream', {
      route: '/api/tasks,/health',
      backfillSec: '30',
    });
    expect(first).toMatchObject({ key: 'live-A', state: LoadingState.Streaming });
    expect(first.data[0].meta.custom.live).toEqual({ connection: 'live', clockOffsetMs: 5, since: 1, dropped: 0 });
    expect(second.state).toBe(LoadingState.Streaming);
    expect(second.data[0].meta.notices[0].text).toBe('Interrupted.');
  });

  it('reports a stream that never connected, and a refused query, as errors', async () => {
    jest.mocked(liveEvents).mockReturnValue(of({ ...base, since: 0, problem: 'Cannot connect.' }));
    expect(await answer([{ queryType: 'live' }])).toMatchObject({
      errors: [{ refId: 'A', message: 'Cannot connect.' }],
    });
    jest.mocked(liveEvents).mockReturnValue(throwError(() => new Error('bad status')));
    expect(await answer([{ queryType: 'live' }])).toMatchObject({ errors: [{ refId: 'A', message: 'bad status' }] });
  });
});

describe('Save & test', () => {
  const live = (s: Partial<LiveState>) =>
    jest
      .mocked(liveEvents)
      .mockReturnValue(
        of({ events: [], connection: 'live', clockOffsetMs: 0, since: 1, dropped: 0, ...s } as LiveState)
      );

  it('needs both the REST API and the live stream', async () => {
    fetch.mockReturnValue(of({ data: { ok: true, events: 12 } }));
    live({});
    expect(await ds.testDatasource()).toMatchObject({
      status: 'success',
      message: expect.stringContaining('12 requests'),
    });
    live({ problem: 'The live stream cannot connect.' });
    expect(await ds.testDatasource()).toMatchObject({
      status: 'error',
      message: expect.stringMatching(/REST API works, but the live stream does not/),
    });
    fetch.mockReturnValue(httpError(502));
    expect(await ds.testDatasource()).toMatchObject({
      status: 'error',
      message: expect.stringMatching(/cannot be reached/),
    });
  });
});

it('lists label values once, for variables', async () => {
  const endpoints = [
    { method: 'GET', route: '/health', count: 1 },
    { method: 'GET', route: '/api/tasks', count: 1 },
  ];
  fetch.mockReturnValue(of({ data: { endpoints } }));
  expect((await ds.labelValues('method')).map((v) => v.text)).toEqual(['GET']);
  expect((await ds.labelValues('route')).map((v) => v.text)).toEqual(['/api/tasks', '/health']);
});
