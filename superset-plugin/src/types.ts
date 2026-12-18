import { QueryFormData, SetDataMaskHook } from '@superset-ui/core';
import { Analysis } from './analysis';

export interface IncidentLensFormData extends QueryFormData {
  requests_metric?: QueryFormData['metric'];
  errors_metric?: QueryFormData['metric'];
  error_threshold?: string | number;
  min_requests?: string | number;
}

export interface IncidentLensChartProps {
  width: number;
  height: number;
  analysis: Analysis;
  threshold: number;
  minRequests: number;
  /** Label of the time column, for the header. */
  timeLabel: string;
  /** Physical column to cross-filter on when an endpoint is clicked; null when that is not possible. */
  filterColumn: string | null;
  /** Endpoints selected by this chart's own cross-filter. */
  selected: string[];
  emitCrossFilters: boolean;
  setDataMask: SetDataMaskHook;
  /** Rows returned and the query's row limit, to warn when the limit cut the data. */
  rowCount: number;
  rowLimit: number | null;
  /** Missing metric or column labels, explained in the chart instead of drawing nothing. */
  problem: string | null;
}
