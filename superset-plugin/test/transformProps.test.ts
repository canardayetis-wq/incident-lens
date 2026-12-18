import { ChartProps } from '@superset-ui/core';
import { supersetTheme } from '@apache-superset/core/theme';
import transformProps from '../src/plugin/transformProps';

const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);
const S = 30_000;
const rawFormData = {
  datasource: '1__table',
  viz_type: 'incident_lens',
  x_axis: 'ts',
  time_grain_sqla: 'PT30S',
  groupby: ['endpoint'],
  requests_metric: 'requests',
  errors_metric: 'errors',
  error_threshold: '0.05',
  min_requests: '5',
  row_limit: 10000,
};
const data = [
  { ts: T0, endpoint: 'POST /api/tasks', requests: 30, errors: 0 },
  { ts: T0 + S, endpoint: 'POST /api/tasks', requests: 30, errors: 30 },
  { ts: T0 + 2 * S, endpoint: 'POST /api/tasks', requests: 30, errors: 27 },
  { ts: T0, endpoint: 'GET /api/tasks', requests: 30, errors: 0 },
];

const make = (over: Record<string, unknown> = {}, rows: unknown[] = data, extra: Record<string, unknown> = {}) =>
  new ChartProps({
    width: 800,
    height: 400,
    formData: { ...rawFormData, ...over },
    queriesData: [{ data: rows }],
    theme: supersetTheme,
    ...extra,
  });

test('finds the incident from the query rows with the 30 s grain', () => {
  const p = transformProps(make());
  expect(p.problem).toBeNull();
  expect(p.analysis.stepMs).toBe(S);
  expect(p.analysis.incidents).toHaveLength(1);
  expect(p.analysis.incidents[0]).toMatchObject({
    endpoint: 'POST /api/tasks',
    start: T0 + S,
    end: T0 + 3 * S,
    requests: 60,
    errors: 57,
  });
  expect([p.threshold, p.minRequests, p.filterColumn, p.rowCount, p.rowLimit]).toEqual([
    0.05,
    5,
    'endpoint',
    4,
    10000,
  ]);
});

test('reads string timestamps as UTC and joins several endpoint columns', () => {
  const rows = [{ ts: '2026-12-18 10:00:30', method: 'POST', route: '/api/tasks', requests: 10, errors: 10 }];
  const p = transformProps(make({ groupby: ['method', 'route'] }, rows));
  expect(p.analysis.endpoints[0].endpoint).toBe('POST · /api/tasks');
  expect(p.analysis.from).toBe(T0 + S);
  expect(p.filterColumn).toBeNull(); // cross-filtering needs exactly one physical column
});

test('explains a missing setting instead of drawing nothing', () => {
  expect(transformProps(make({ errors_metric: undefined })).problem).toMatch(/Requests and Errors/);
  expect(transformProps(make({ groupby: [] })).problem).toMatch(/endpoint column/);
  expect(transformProps(make({ x_axis: undefined })).problem).toMatch(/time column/);
  expect(transformProps(make({ time_grain_sqla: undefined })).problem).toMatch(/time grain/);
  expect(transformProps(make({}, [{ other: 1 }])).problem).toMatch(/no column "ts"/);
});

test('falls back to the defaults for unreadable rule values', () => {
  const p = transformProps(make({ error_threshold: 'x', min_requests: '' }));
  expect([p.threshold, p.minRequests]).toEqual([0.05, 5]);
});

test('passes the cross-filter state and hook through', () => {
  const setDataMask = jest.fn();
  const p = transformProps(
    make({}, data, { hooks: { setDataMask }, filterState: { selectedValues: ['GET /api/tasks'] }, emitCrossFilters: true }),
  );
  expect(p.selected).toEqual(['GET /api/tasks']);
  expect(p.emitCrossFilters).toBe(true);
  p.setDataMask({});
  expect(setDataMask).toHaveBeenCalled();
});
