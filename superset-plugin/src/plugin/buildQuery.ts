import {
  buildQueryContext,
  ensureIsArray,
  getXAxisColumn,
  isXAxisSet,
  QueryFormData,
} from '@superset-ui/core';

/**
 * One query: rows grouped by time bucket (x-axis with the time grain) and endpoint column(s),
 * with the request and error metrics. No post-processing: the chart needs the long format.
 */
export default function buildQuery(formData: QueryFormData) {
  const { groupby, requests_metric, errors_metric } = formData;
  return buildQueryContext(formData, baseQueryObject => [
    {
      ...baseQueryObject,
      columns: [
        ...(isXAxisSet(formData) ? ensureIsArray(getXAxisColumn(formData)) : []),
        ...ensureIsArray(groupby),
      ],
      metrics: [requests_metric, errors_metric].filter(Boolean),
      orderby: [],
      post_processing: [],
    },
  ]);
}
