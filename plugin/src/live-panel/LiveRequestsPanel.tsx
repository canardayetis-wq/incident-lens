import React, { useLayoutEffect, useMemo, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, LoadingState, PanelProps, dateTimeFormat } from '@grafana/data';
import { Badge, Button, useStyles2 } from '@grafana/ui';
import { STUDENT_NAME } from '../student';
import { LiveEvent, WindowSummary, burstRange, endpointOf, isError, readLive, summarize } from './liveData';
import { LivePanelOptions } from './types';

type Props = PanelProps<LivePanelOptions>;

const FEED_ROWS = 100;
const percent = (v: number | null) => (v === null ? '–' : `${(v * 100).toFixed(1)}%`);
const millis = (v: number | null) => (v === null ? '–' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);

/** The browser time, once a second, so the window keeps moving when no request arrives. */
function useClock(running: boolean): number {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    if (!running) {
      return;
    }
    const tick = () => setNow(Date.now());
    tick(); // at once: after a pause the old time would show a window that is long over
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

export function LiveRequestsPanel({ data, width, height, options, timeZone, onChangeTimeRange }: Props) {
  const styles = useStyles2(getStyles);
  const [paused, setPaused] = useState<{ events: LiveEvent[]; since: number; now: number }>();
  const [endpoint, setEndpoint] = useState<string>();
  const [errorsOnly, setErrorsOnly] = useState(false);

  const live = useMemo(() => readLive(data.series), [data.series]);
  const incoming = live?.events;
  // Without a connection the present is unknown, so the window waits instead of filling with silence.
  const clock = useClock(live?.meta.connection === 'live' && !paused);

  // The window ends at the server's present. An event can be newer than the last tick of the clock.
  const now = paused?.now ?? Math.max(clock + (live?.meta.clockOffsetMs ?? 0), incoming?.at(-1)?.time ?? 0);
  const since = paused?.since ?? live?.meta.since;
  const events = paused?.events ?? incoming;

  const selected = useMemo(
    () => (endpoint ? events?.filter((e) => endpointOf(e) === endpoint) : events) ?? [],
    [events, endpoint]
  );
  const all = useMemo(
    () => summarize(events ?? [], now, options.windowSec, since),
    [events, now, options.windowSec, since]
  );
  const shown = endpoint ? summarize(selected, now, options.windowSec, since) : all;

  const title = `Live Requests · ${STUDENT_NAME}`;
  if (!events || since === undefined) {
    const error = data.errors?.[0]?.message;
    return (
      <div className={styles.panel} style={{ width, height }}>
        <h4 className={styles.title}>{title}</h4>
        <p role="status">
          {error ??
            (data.state === LoadingState.Loading
              ? 'Connecting to the live stream…'
              : 'This panel needs a "Live stream" query of the Tasks API Events data source.')}
        </p>
      </div>
    );
  }

  const breach = shown.errorRatio !== null && shown.errorRatio > options.errorRatioThreshold;
  const togglePause = () => setPaused(paused ? undefined : { events, since, now });
  const waiting = paused ? (incoming ?? []).filter((e) => e.time > paused.now).length : 0;
  const feed = selected
    .filter((e) => e.time <= now && (!errorsOnly || isError(e)))
    .slice(-FEED_ROWS)
    .reverse();
  const uncoveredSec = Math.round(options.windowSec - shown.coveredSec);
  const sideBySide = width >= 640;
  const formatTime = (ms: number) => dateTimeFormat(ms, { timeZone, format: 'HH:mm:ss.SSS' });

  return (
    <div className={styles.panel} style={{ width, height }} data-testid="live-requests">
      <div className={styles.row}>
        <h4 className={styles.title}>{title}</h4>
        <ConnectionBadge paused={paused !== undefined} connection={live?.meta.connection} />
        <span className={styles.spacer} />
        {shown.firstError !== undefined && breach && (
          <Button
            size="sm"
            icon="search"
            onClick={() => onChangeTimeRange(burstRange(shown.firstError!, now))}
            tooltip="Sets the dashboard time range to this error burst, so Incident Lens can investigate it"
          >
            Zoom to errors
          </Button>
        )}
        <Button size="sm" variant="secondary" icon={paused ? 'play' : 'pause'} onClick={togglePause}>
          {paused ? `Resume${waiting ? ` (${waiting} new)` : ''}` : 'Pause'}
        </Button>
      </div>

      <div className={styles.row}>
        <Stat label="Requests/s" value={shown.perSecond?.toFixed(1) ?? '–'} />
        <Stat label="Errors" value={percent(shown.errorRatio)} alarm={breach} />
        <Stat label="p95" value={millis(shown.p95Ms)} />
        <span className={styles.muted}>
          last {options.windowSec} s · {endpoint ?? 'all endpoints'} · {shown.requests}{' '}
          {shown.requests === 1 ? 'request' : 'requests'}
        </span>
        {uncoveredSec > 0 && (
          <span className={styles.warning} role="note">
            Partial: no data for {uncoveredSec} s of this window. The numbers cover the rest.
          </span>
        )}
        {live && live.ignored > 0 && (
          <span className={styles.warning} role="note">
            Only query {live.refId} is shown. This panel uses one live query.
          </span>
        )}
      </div>

      <Bars summary={shown} width={width} windowSec={options.windowSec} />

      <div className={cx(styles.details, sideBySide && styles.sideBySide)}>
        <div className={styles.scroll}>
          <table className={styles.table} aria-label="Endpoints">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Requests</th>
                <th>Errors</th>
                <th>p95</th>
              </tr>
            </thead>
            <tbody>
              {all.endpoints.map((row) => (
                <tr key={row.endpoint} className={cx(row.endpoint === endpoint && styles.selected)}>
                  <td>
                    <button
                      className={styles.link}
                      aria-pressed={row.endpoint === endpoint}
                      onClick={() => setEndpoint(row.endpoint === endpoint ? undefined : row.endpoint)}
                    >
                      {row.endpoint}
                    </button>
                  </td>
                  <td>{row.requests}</td>
                  <td className={cx(row.errors > 0 && styles.alarm)}>{row.errors}</td>
                  <td>{millis(row.p95Ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {all.requests === 0 && <p role="status">No requests in the last {options.windowSec} s.</p>}
          {endpoint && (
            <Button size="sm" fill="text" onClick={() => setEndpoint(undefined)}>
              Show all endpoints
            </Button>
          )}
        </div>

        {options.showFeed && (
          <div className={styles.scroll}>
            <label className={styles.filter}>
              <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.currentTarget.checked)} />{' '}
              Errors only
            </label>
            <table className={styles.table} aria-label="Latest requests">
              <tbody>
                {feed.map((e, i) => (
                  <tr key={`${e.time}-${feed.length - i}`} className={cx(isError(e) && styles.alarm)}>
                    <td>{formatTime(e.time)}</td>
                    <td>{e.status}</td>
                    <td>{endpointOf(e)}</td>
                    <td>{millis(e.durationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {feed.length === 0 && <p className={styles.muted}>No {errorsOnly ? 'errors' : 'requests'} to show.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function ConnectionBadge({ paused, connection }: { paused: boolean; connection?: 'live' | 'reconnecting' }) {
  if (paused) {
    return <Badge color="blue" icon="pause" text="PAUSED" />;
  }
  if (connection === 'live') {
    return <Badge color="green" icon="circle" text="LIVE" tooltip="Connected over WebSocket" />;
  }
  if (connection === 'reconnecting') {
    return <Badge color="orange" icon="sync" text="RECONNECTING" />;
  }
  return null;
}

function Stat({ label, value, alarm }: { label: string; value: string; alarm?: boolean }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={cx(styles.stat, alarm && styles.alarmBox)} data-testid={`live-${label}`}>
      <span className={styles.muted}>{label}</span> <strong>{value}</strong>
    </div>
  );
}

const CHART_HEIGHT = 56;

function Bars({ summary, width, windowSec }: { summary: WindowSummary; width: number; windowSec: number }) {
  const styles = useStyles2(getStyles);
  const { bars } = summary;
  const max = Math.max(1, ...bars.map((b) => b.ok + b.errors));
  const barWidth = width / bars.length;
  const scale = (n: number) => (n / max) * (CHART_HEIGHT - 2);
  return (
    <svg
      className={styles.chart}
      width={width}
      height={CHART_HEIGHT}
      role="img"
      aria-label={`Requests in the last ${windowSec} s: ${summary.requests}, of which ${summary.errors} errors`}
    >
      {bars.map((b, i) => {
        const errors = scale(b.errors);
        const ok = scale(b.ok);
        const x = i * barWidth;
        const w = Math.max(1, barWidth - 1);
        return (
          <React.Fragment key={i}>
            <rect className={styles.okBar} x={x} y={CHART_HEIGHT - errors - ok} width={w} height={ok} />
            <rect className={styles.errorBar} x={x} y={CHART_HEIGHT - errors} width={w} height={errors} />
          </React.Fragment>
        );
      })}
    </svg>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1), overflow: 'hidden' }),
  row: css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: theme.spacing(1), flexShrink: 0 }),
  title: css({ margin: 0, fontSize: theme.typography.h5.fontSize }),
  spacer: css({ flexGrow: 1 }),
  muted: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
  warning: css({ color: theme.colors.warning.text, fontSize: theme.typography.bodySmall.fontSize }),
  stat: css({
    padding: theme.spacing(0.5, 1),
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
  }),
  alarmBox: css({ borderColor: theme.colors.error.border, background: theme.colors.error.transparent }),
  alarm: css({ color: theme.colors.error.text }),
  chart: css({ display: 'block', flexShrink: 0, borderBottom: `1px solid ${theme.colors.border.medium}` }),
  okBar: css({ fill: theme.visualization.getColorByName('blue') }),
  errorBar: css({ fill: theme.colors.error.main }),
  details: css({
    display: 'grid',
    gap: theme.spacing(2),
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridAutoRows: 'minmax(0, 1fr)',
    flex: 1,
    minHeight: 0,
  }),
  sideBySide: css({ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' }),
  scroll: css({ overflow: 'auto', minHeight: 0 }),
  table: css({
    width: '100%',
    fontSize: theme.typography.bodySmall.fontSize,
    fontVariantNumeric: 'tabular-nums',
    'td, th': { padding: theme.spacing(0.25, 1, 0.25, 0), whiteSpace: 'nowrap' },
    th: { color: theme.colors.text.secondary, fontWeight: theme.typography.fontWeightRegular },
  }),
  selected: css({ background: theme.colors.action.selected }),
  link: css({
    background: 'none',
    border: 0,
    padding: 0,
    color: theme.colors.text.link,
    '&:hover': { textDecoration: 'underline' },
  }),
  filter: css({ fontSize: theme.typography.bodySmall.fontSize, cursor: 'pointer' }),
});
