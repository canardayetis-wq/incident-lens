import { useCallback } from 'react';
import { styled } from '@apache-superset/core/theme';
import { Bucket, EndpointSummary, Incident } from './analysis';
import { STUDENT_ID, STUDENT_NAME } from './student';
import { IncidentLensChartProps } from './types';

const MAX_INCIDENTS = 6;
const COMPACT_WIDTH = 560;

const pct = (v: number | null) => (v === null ? '–' : `${(v * 100).toFixed(1)}%`);
const pad = (n: number) => String(n).padStart(2, '0');

/** Times are UTC: Superset stores and returns naive UTC timestamps for this dataset. */
export function clock(ms: number, withDate = false): string {
  const d = new Date(ms);
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return withDate ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${time}` : time;
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return rest ? `${m} min ${rest} s` : `${m} min`;
  const h = Math.floor(m / 60);
  if (h >= 24 && h % 24 === 0 && m % 60 === 0) return `${h / 24} d`;
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** "30 s", "1 d", "1 month", "3 months", "1 year". */
export function bucketLabel(stepMs: number, months?: number): string {
  if (!months) return duration(stepMs);
  if (months % 12 === 0) return months === 12 ? '1 year' : `${months / 12} years`;
  return months === 1 ? '1 month' : `${months} months`;
}

const Root = styled.div<{ width: number; height: number }>`
  width: ${({ width }) => width}px;
  height: ${({ height }) => height}px;
  overflow: auto;
  box-sizing: border-box;
  padding: ${({ theme }) => theme.sizeUnit * 2}px;
  color: ${({ theme }) => theme.colorText};
  font-size: ${({ theme }) => theme.fontSizeSM}px;
  font-variant-numeric: tabular-nums;

  .il-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: ${({ theme }) => theme.sizeUnit * 2}px;
  }
  .il-title {
    font-size: ${({ theme }) => theme.fontSizeSM + 4}px;
    font-weight: 600;
  }
  .il-author,
  .il-muted {
    color: ${({ theme }) => theme.colorTextSecondary};
  }
  .il-rule {
    margin: ${({ theme }) => theme.sizeUnit}px 0 ${({ theme }) => theme.sizeUnit * 2}px;
  }
  .il-notice {
    margin: ${({ theme }) => theme.sizeUnit * 2}px 0;
    padding: ${({ theme }) => theme.sizeUnit * 2}px;
    border-left: 3px solid ${({ theme }) => theme.colorWarning};
    background: ${({ theme }) => theme.colorFillSecondary};
  }
  .il-incidents {
    list-style: none;
    margin: 0 0 ${({ theme }) => theme.sizeUnit * 3}px;
    padding: 0;
  }
  .il-incidents li {
    padding: ${({ theme }) => theme.sizeUnit}px ${({ theme }) => theme.sizeUnit * 2}px;
    border-left: 3px solid ${({ theme }) => theme.colorError};
    margin-bottom: ${({ theme }) => theme.sizeUnit}px;
    background: ${({ theme }) => theme.colorFillSecondary};
  }
  .il-ok {
    border-left-color: ${({ theme }) => theme.colorSuccess} !important;
  }
  .il-more {
    border-left-color: ${({ theme }) => theme.colorBorderSecondary} !important;
  }
  .il-unjudged {
    border-left-color: ${({ theme }) => theme.colorWarning} !important;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th,
  td {
    text-align: left;
    padding: ${({ theme }) => theme.sizeUnit}px ${({ theme }) => theme.sizeUnit * 1.5}px;
    border-bottom: 1px solid ${({ theme }) => theme.colorBorderSecondary};
    white-space: nowrap;
    vertical-align: middle;
  }
  th {
    color: ${({ theme }) => theme.colorTextSecondary};
    font-weight: 500;
  }
  td.num,
  th.num {
    text-align: right;
  }
  tbody tr {
    cursor: pointer;
  }
  tbody tr:hover {
    background: ${({ theme }) => theme.colorFillSecondary};
  }
  tr.il-selected {
    outline: 2px solid ${({ theme }) => theme.colorPrimary};
    outline-offset: -2px;
  }
  .il-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    margin-right: 6px;
  }
  .il-breach {
    background: ${({ theme }) => theme.colorError};
  }
  .il-okdot {
    background: ${({ theme }) => theme.colorSuccess};
  }
  .il-sparse,
  .il-idle {
    background: ${({ theme }) => theme.colorTextTertiary};
  }
  svg .bar {
    fill: ${({ theme }) => theme.colorTextTertiary};
  }
  svg .err {
    fill: ${({ theme }) => theme.colorError};
  }
  svg .band {
    fill: ${({ theme }) => theme.colorError};
    opacity: 0.15;
  }
  svg .sparse {
    opacity: 0.35;
  }
`;

function Timeline({
  e,
  from,
  to,
  stepMs,
  width,
}: {
  e: EndpointSummary;
  from: number;
  to: number;
  stepMs: number;
  width: number;
}) {
  const h = 26;
  const span = Math.max(to - from, stepMs);
  const x = (t: number) => ((t - from) / span) * width;
  const bw = Math.max(1, (stepMs / span) * width - 1);
  const max = Math.max(1, ...e.buckets.map(b => b.requests));
  const y = (n: number) => (n / max) * (h - 2);
  return (
    <svg width={width} height={h} role="img" aria-label={`Requests and errors over time for ${e.endpoint}`}>
      {e.incidents.map(i => (
        <rect key={`band-${i.start}`} className="band" x={x(i.start)} y={0} width={Math.max(1, x(i.end) - x(i.start))} height={h} />
      ))}
      {e.buckets.map((b: Bucket) => (
        <g key={b.time} className={b.sparse ? 'sparse' : undefined}>
          <title>{`${clock(b.time)} UTC · ${b.requests} requests, ${b.errors} errors (${pct(b.ratio)})`}</title>
          <rect className="bar" x={x(b.time)} y={h - y(b.requests)} width={bw} height={y(b.requests)} />
          <rect className="err" x={x(b.time)} y={h - y(b.errors)} width={bw} height={y(b.errors)} />
        </g>
      ))}
    </svg>
  );
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The end gets its date too when it falls on another day than the start (calendar grains, midnight). */
function span(start: number, end: number, withDate: boolean): string {
  return `${clock(start, withDate)}–${clock(end, withDate && day(end) !== day(start))} UTC`;
}

function incidentText(i: Incident, withDate: boolean): string {
  return (
    `${span(i.start, i.end, withDate)} (${duration(i.end - i.start)}): ` +
    `${i.errors} of ${i.requests} requests failed (${pct(i.ratio)}), peak ${pct(i.peak)} at ${clock(i.peakTime, withDate)}`
  );
}

export default function IncidentLensChart(props: IncidentLensChartProps) {
  const {
    width,
    height,
    analysis,
    threshold,
    minRequests,
    filterColumn,
    selected,
    emitCrossFilters,
    setDataMask,
    rowCount,
    rowLimit,
    problem,
  } = props;
  const { endpoints, incidents, from, to, stepMs, months } = analysis;
  const judged = endpoints.some(e => e.buckets.some(b => b.requests > 0 && !b.sparse));
  // The newest incidents matter most; older ones stay shaded in the timelines.
  const listed = [...incidents].sort((a, b) => b.start - a.start || b.peak - a.peak).slice(0, MAX_INCIDENTS);
  const compact = width < COMPACT_WIDTH;
  const withDate = from !== null && to !== null && day(from) !== day(to - 1);
  const canFilter = emitCrossFilters && filterColumn !== null;

  const toggle = useCallback(
    (endpoint: string) => {
      if (!canFilter) return;
      const values = selected.includes(endpoint) ? [] : [endpoint];
      setDataMask({
        extraFormData: {
          filters: values.length ? [{ col: filterColumn as string, op: 'IN', val: values }] : [],
        },
        filterState: {
          value: values.length ? values : null,
          selectedValues: values.length ? values : null,
          label: values.join(', ') || undefined,
        },
      });
    },
    [canFilter, filterColumn, selected, setDataMask],
  );

  const timelineWidth = compact ? Math.max(120, width - 40) : Math.max(120, Math.min(640, width - 470));

  return (
    <Root width={width} height={height} data-test="incident-lens-chart">
      <div className="il-head">
        <span className="il-title">Incident Lens</span>
        <span className="il-author">
          Developed by {STUDENT_NAME}
          {STUDENT_ID ? ` · ${STUDENT_ID}` : ''}
        </span>
      </div>
      <div className="il-rule il-muted">
        Error ratio above {pct(threshold)} in {bucketLabel(stepMs, months)} buckets with at least {minRequests} requests
        {from !== null && to !== null ? ` · ${span(from, to, withDate)}` : ''}
      </div>

      {problem && <div className="il-notice">{problem}</div>}
      {!problem && rowLimit !== null && rowCount >= rowLimit && (
        <div className="il-notice">
          The row limit ({rowLimit}) cut the result, so later buckets may be missing. Raise the row limit or narrow the
          time range.
        </div>
      )}
      {!problem && endpoints.length === 0 && <div className="il-notice">No requests in this time range.</div>}

      {!problem && endpoints.length > 0 && (
        <>
          <ul className="il-incidents">
            {incidents.length === 0 && judged && (
              <li className="il-ok">No incident: no bucket with at least {minRequests} requests is above the threshold.</li>
            )}
            {incidents.length === 0 && !judged && (
              <li className="il-unjudged">
                Not judged: no bucket has {minRequests} or more requests. Lower the minimum or choose a longer time grain.
              </li>
            )}
            {listed.map(i => (
              <li key={`${i.endpoint}-${i.start}`}>
                <strong>{i.endpoint}</strong> · {incidentText(i, withDate)}
              </li>
            ))}
            {incidents.length > MAX_INCIDENTS && (
              <li className="il-more">
                {incidents.length - MAX_INCIDENTS} earlier incident(s) not listed; they are shaded in the timelines below.
              </li>
            )}
          </ul>

          <table>
            <thead>
              <tr>
                <th>Endpoint</th>
                <th className="num">Requests</th>
                <th className="num">Errors</th>
                <th className="num">Error ratio</th>
                <th className="num">Incidents</th>
                {!compact && <th>Requests (grey) and errors (red)</th>}
              </tr>
            </thead>
            <tbody>
              {endpoints.map(e => {
                const dot = e.status === 'ok' ? 'il-okdot' : `il-${e.status}`;
                const isSelected = selected.includes(e.endpoint);
                const line =
                  from !== null && to !== null ? (
                    <Timeline e={e} from={from} to={to} stepMs={stepMs} width={timelineWidth} />
                  ) : null;
                return [
                  <tr
                    key={e.endpoint}
                    className={isSelected ? 'il-selected' : undefined}
                    onClick={() => toggle(e.endpoint)}
                    title={canFilter ? 'Click to filter the dashboard to this endpoint' : undefined}
                  >
                    <td>
                      <span className={`il-dot ${dot}`} aria-hidden />
                      {e.endpoint}
                      <span className="il-muted"> {e.status}</span>
                    </td>
                    <td className="num">{e.requests}</td>
                    <td className="num">{e.errors}</td>
                    <td className="num">{pct(e.ratio)}</td>
                    <td className="num">{e.incidents.length}</td>
                    {!compact && <td>{line}</td>}
                  </tr>,
                  compact ? (
                    <tr key={`${e.endpoint}-line`} onClick={() => toggle(e.endpoint)}>
                      <td colSpan={5}>{line}</td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </>
      )}
    </Root>
  );
}
