import { QueryFormData, TimeGranularity } from '@superset-ui/core';
import buildQuery from '../src/plugin/buildQuery';

const formData: QueryFormData = {
  datasource: '1__table',
  viz_type: 'incident_lens',
  x_axis: 'ts',
  // SQLite offers a 30 s grain, which Superset's TimeGranularity list does not name.
  time_grain_sqla: 'PT30S' as unknown as TimeGranularity,
  groupby: ['endpoint'],
  requests_metric: 'requests',
  errors_metric: { expressionType: 'SQL', sqlExpression: 'SUM(is_error)', label: 'errors' },
  adhoc_filters: [],
  row_limit: 10000,
};

test('one query: time bucket and endpoint columns, both metrics, no post-processing', () => {
  const { queries } = buildQuery(formData);
  expect(queries).toHaveLength(1);
  const [q] = queries;
  expect(q.columns).toHaveLength(2);
  expect(q.columns?.[0]).toMatchObject({ sqlExpression: 'ts', columnType: 'BASE_AXIS', timeGrain: 'PT30S' });
  expect(q.columns?.[1]).toBe('endpoint');
  expect(q.metrics).toEqual(['requests', formData.errors_metric]);
  expect(q.post_processing).toEqual([]);
  expect(q.row_limit).toBe(10000);
});

test('a missing metric is left out instead of sent as null', () => {
  const { queries } = buildQuery({ ...formData, errors_metric: undefined });
  expect(queries[0].metrics).toEqual(['requests']);
});
