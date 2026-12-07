import React, { useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, PanelProps } from '@grafana/data';
import { Button, Combobox, ComboboxOption, useStyles2 } from '@grafana/ui';
import { PanelOptions } from '../types';
import { STUDENT_NAME } from '../student';
import {
  BaselineState,
  Comparison,
  MetricSummary,
  Point,
  WindowSummary,
  compareEndpoint,
  pickEndpoint,
} from '../analysis';
import { CheckedFinding, evidenceFor, investigate, prepareAnalysis, proxyCall } from '../evidence';
import { MetricChart } from './MetricChart';
import { InvestigationView, InvestigationState } from './InvestigationView';

interface Highlight {
  endpoint: string;
  metric: string;
  from: number;
  to: number;
}

type Props = PanelProps<PanelOptions>;

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const num = (v: number) => String(Number(v.toPrecision(3)));
const ms = (v: number) => `${Math.round(v)} ms`;

/** Show a metric value, or why there is none. A missing or idle metric is never shown as 0. */
export function show(m: MetricSummary, format: (v: number) => string): string {
  if (m.availability === 'missing') {
    return 'no samples';
  }
  if (m.availability === 'idle' || m.value === null) {
    return 'no traffic';
  }
  if (m.availability === 'sparse') {
    return `${format(m.value)} (sparse)`;
  }
  if (m.availability === 'partial') {
    return `${format(m.value)} (partial: ${m.points} of ${m.applicable} samples)`;
  }
  return format(m.value);
}

function baselineText(state: BaselineState, prev: WindowSummary | null): string | null {
  switch (state) {
    case 'ok':
      return null;
    case 'none':
      return 'no baseline';
    case 'sparse':
      return `baseline too short (${prev?.traffic.points ?? 0} samples)`;
    case 'inactive':
      return `baseline mostly idle (${prev?.activePoints ?? 0} of ${prev?.traffic.points ?? 0} samples active)`;
  }
}

/** Error ratio only where both series were observed and requests were > 0; gaps stay gaps. */
function errorRatioSeries(req: Point[] = [], err: Point[] = []): Point[] {
  const r = new Map(req.map((p) => [p.t, p.v]));
  return err.flatMap((p) => {
    const q = r.get(p.t);
    return q !== undefined && q > 0 ? [{ t: p.t, v: p.v / q }] : [];
  });
}

const scale = (pts: Point[] = [], k: number): Point[] => pts.map((p) => ({ t: p.t, v: p.v * k }));

export const IncidentLensPanel: React.FC<Props> = ({ data, options, timeRange, timeZone, onChangeTimeRange }) => {
  const styles = useStyles2(getStyles);
  const [override, setOverride] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<InvestigationState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<Highlight | null>(null);

  const from = timeRange?.from?.valueOf() ?? 0;
  const to = timeRange?.to?.valueOf() ?? 0;
  const requestIntervalMs = data.request?.intervalMs;
  // Shared with the stage 4 benchmark runner (bench/), so both build the same evidence.
  const prepared = useMemo(
    () => prepareAnalysis(data.series, from, to, options, requestIntervalMs),
    [data.series, from, to, options, requestIntervalMs]
  );
  const { grouped, step, options: opts } = prepared;
  const stepMs = step.ms;
  const stepTrusted = opts.stepTrusted ?? true;
  const endpoints = Object.keys(grouped).sort();
  const selected = override && grouped[override] ? override : pickEndpoint(grouped, opts);
  const comparisons = endpoints.map((e) => compareEndpoint(grouped, e, opts));
  const cmp = selected ? compareEndpoint(grouped, selected, opts) : null;
  const g = selected ? grouped[selected] : undefined;

  const header = (
    <div className={styles.header}>
      Incident Lens · {STUDENT_NAME}
    </div>
  );

  if (!cmp || !selected) {
    return (
      <div className={styles.wrapper}>
        {header}
        <div className={styles.empty}>No data for the selected time range</div>
      </div>
    );
  }

  const aiUrl = options?.aiProxyUrl || 'http://localhost:8787/investigate';
  const aiMode = options?.aiMode ?? 'mock';
  const aiArm = options?.aiArm ?? 'selected';

  const run = async () => {
    if (stepMs === null) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const doc = evidenceFor(aiArm, prepared, from, to);
      if (!doc) {
        return;
      }
      const inv = await investigate(doc, grouped, aiMode, proxyCall(aiUrl));
      setResult({ inv, from, to });
      setHighlight(null);
    } catch (e) {
      setResult(null);
      setError(
        e instanceof TypeError ? `ai-proxy unreachable at ${aiUrl}` : e instanceof Error ? e.message : String(e)
      );
    } finally {
      setRunning(false);
    }
  };

  const showFinding = (f: CheckedFinding) => {
    setOverride(f.endpoint);
    if (f.range) {
      setHighlight({ endpoint: f.endpoint, metric: f.metric, from: f.range.from, to: f.range.to });
    }
  };
  const zoomFinding = (f: CheckedFinding) => {
    if (f.range && stepMs !== null) {
      onChangeTimeRange?.({ from: f.range.from - stepMs, to: f.range.to + stepMs });
    }
  };
  const hl = (metric: string) =>
    highlight && highlight.endpoint === selected && highlight.metric === metric
      ? { from: highlight.from, to: highlight.to }
      : undefined;

  const breached = (m: string) => cmp.breaches.some((b) => b.metric === m);
  const options_: Array<ComboboxOption<string>> = endpoints.map((e) => ({ label: e, value: e }));

  return (
    <div className={styles.wrapper}>
      {header}
      <div className={styles.selector}>
        <span>Endpoint</span>
        <div className={styles.select}>
          <Combobox
            id="incident-lens-endpoint"
            aria-label="Endpoint"
            options={options_}
            value={selected}
            onChange={(v) => setOverride(v.value)}
          />
        </div>
      </div>

      {!stepTrusted && (
        <div className={styles.notice} data-testid="step-untrusted">
          Query step unknown{stepMs !== null ? ` (inferred ${num(stepMs / 1000)} s)` : ''}: coverage not verified, no
          full-window evidence
        </div>
      )}

      {cmp.status === 'insufficient' && (
        <div className={styles.notice}>
          Insufficient data: {cmp.current.traffic.points} of {opts.minPoints} required points for {selected}
        </div>
      )}

      {cmp.current.traffic.points >= opts.minPoints && cmp.untested.some((m) => m !== 'traffic') && (
        <div className={styles.notice} data-testid="untested">
          Not tested for {selected}: {cmp.untested.filter((m) => m !== 'traffic').join(', ')} (missing, sparse or
          partial samples)
        </div>
      )}
      <div className={styles.cards}>
        <Card
          styles={styles}
          label="Requests/s"
          cur={show(cmp.current.traffic, num)}
          sub={compareText(cmp, 'traffic', num, relChange)}
          breach={breached('traffic')}
        />
        <Card
          styles={styles}
          label="Error ratio"
          cur={show(cmp.current.errorRatio, pct)}
          sub={compareText(cmp, 'errorRatio', pct, (c, p) => `${((c - p) * 100).toFixed(1)} pp`)}
          breach={breached('errorRatio')}
        />
        <Card
          styles={styles}
          label="p95 latency"
          cur={show(cmp.current.p95, ms)}
          sub={compareText(cmp, 'p95', ms, relChange)}
          breach={breached('p95')}
        />
      </div>

      <div className={styles.sectionTitle}>AI investigation</div>
      <div className={styles.ai}>
        <Button size="sm" onClick={run} disabled={running || stepMs === null}>
          {stepMs === null ? 'query step unknown' : `Investigate (${aiMode})`}
        </Button>
        {error && (
          <div className={styles.bad} role="alert">
            {error}
          </div>
        )}
        {result && (
          <InvestigationView
            state={result}
            panelFrom={from}
            panelTo={to}
            timeZone={timeZone}
            onShow={showFinding}
            onZoom={zoomFinding}
          />
        )}
      </div>

      <div className={styles.charts}>
        <MetricChart
          title="Requests/s"
          highlight={hl('traffic')}
          unit="req/s"
          from={from}
          to={to}
          current={g?.req ?? []}
          previous={g?.req_prev ?? []}
          timeZone={timeZone}
          onChangeTimeRange={onChangeTimeRange}
        />
        <MetricChart
          title="Error ratio"
          highlight={hl('errorRatio')}
          unit="%"
          from={from}
          to={to}
          current={scale(errorRatioSeries(g?.req, g?.err), 100)}
          previous={scale(errorRatioSeries(g?.req_prev, g?.err_prev), 100)}
          threshold={opts.errorRatioThreshold * 100}
          timeZone={timeZone}
          onChangeTimeRange={onChangeTimeRange}
        />
        <MetricChart
          title="p95 latency"
          highlight={hl('p95')}
          unit="ms"
          from={from}
          to={to}
          current={scale(g?.p95, 1000)}
          previous={scale(g?.p95_prev, 1000)}
          threshold={opts.p95ThresholdMs}
          timeZone={timeZone}
          onChangeTimeRange={onChangeTimeRange}
        />
      </div>

      <div className={styles.sectionTitle}>All endpoints</div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Endpoint</th>
            <th>Status</th>
            <th>Error ratio</th>
            <th>p95</th>
            <th>req/s</th>
            <th>Breaches</th>
          </tr>
        </thead>
        <tbody>
          {comparisons.map((c: Comparison) => (
            <tr
              key={c.endpoint}
              data-testid={`row-${c.endpoint}`}
              aria-selected={c.endpoint === selected}
              className={c.endpoint === selected ? styles.selectedRow : styles.row}
              onClick={() => setOverride(c.endpoint)}
            >
              <td>{c.endpoint}</td>
              <td className={c.status === 'breach' ? styles.bad : c.status === 'ok' ? undefined : styles.muted}>
                {c.status}
              </td>
              <td>{show(c.current.errorRatio, pct)}</td>
              <td>{show(c.current.p95, ms)}</td>
              <td>{show(c.current.traffic, num)}</td>
              <td>{c.breaches.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

function relChange(cur: number, prev: number): string {
  if (prev <= 0) {
    return 'n/a';
  }
  const d = (cur / prev - 1) * 100;
  return `${d >= 0 ? '+' : ''}${d.toFixed(0)}%`;
}

/** "before: X (change)" only for a usable baseline and an observed metric in both windows. */
function compareText(
  cmp: Comparison,
  m: 'traffic' | 'errorRatio' | 'p95',
  format: (v: number) => string,
  change: (cur: number, prev: number) => string
): string {
  const base = baselineText(cmp.baseline, cmp.previous);
  if (base) {
    return base;
  }
  const prev = cmp.previous![m];
  const cur = cmp.current[m];
  if (prev.availability !== 'ok' || prev.value === null) {
    return `before: ${show(prev, format)}`;
  }
  if (cur.availability !== 'ok' || cur.value === null) {
    return `before: ${format(prev.value)}`;
  }
  return `before: ${format(prev.value)} (${change(cur.value, prev.value)})`;
}

const Card: React.FC<{
  styles: ReturnType<typeof getStyles>;
  label: string;
  cur: string;
  sub: string;
  breach: boolean;
}> = ({ styles, label, cur, sub, breach }) => (
  <div className={breach ? styles.cardBreach : styles.card} data-breach={breach} data-testid={`card-${label}`}>
    <div className={styles.cardLabel}>
      {label}
      {breach ? ' · breach' : ''}
    </div>
    <div className={styles.cardValue}>{cur}</div>
    <div className={styles.cardSub}>{sub}</div>
  </div>
);

const getStyles = (theme: GrafanaTheme2) => {
  const card = {
    flex: '1 1 160px',
    minWidth: 0,
    padding: theme.spacing(1),
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
  };
  return {
    wrapper: css({ height: '100%', overflow: 'auto', padding: theme.spacing(1) }),
    header: css({
      fontSize: theme.typography.h5.fontSize,
      fontWeight: theme.typography.fontWeightBold,
      marginBottom: theme.spacing(1),
    }),
    empty: css({ color: theme.colors.text.secondary }),
    notice: css({
      color: theme.colors.warning.text,
      marginBottom: theme.spacing(1),
    }),
    selector: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), marginBottom: theme.spacing(1) }),
    select: css({ flex: '1 1 auto', maxWidth: 320, minWidth: 160 }),
    ai: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(0.5), marginBottom: theme.spacing(1) }),
    cards: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(1), marginBottom: theme.spacing(1) }),
    card: css(card),
    cardBreach: css({
      ...card,
      border: `1px solid ${theme.colors.error.border}`,
      background: theme.colors.error.transparent,
    }),
    cardLabel: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    cardValue: css({ fontSize: theme.typography.h3.fontSize, fontWeight: theme.typography.fontWeightMedium }),
    cardSub: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    charts: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(0.5), marginBottom: theme.spacing(1) }),
    sectionTitle: css({ fontWeight: theme.typography.fontWeightMedium, marginBottom: theme.spacing(0.5) }),
    table: css({
      width: '100%',
      borderCollapse: 'collapse',
      fontSize: theme.typography.bodySmall.fontSize,
      'th, td': {
        textAlign: 'left',
        padding: theme.spacing(0.5, 1),
        borderBottom: `1px solid ${theme.colors.border.weak}`,
      },
      th: { color: theme.colors.text.secondary },
    }),
    row: css({ cursor: 'pointer', '&:hover': { background: theme.colors.action.hover } }),
    selectedRow: css({ cursor: 'pointer', background: theme.colors.action.selected }),
    bad: css({ color: theme.colors.error.text }),
    muted: css({ color: theme.colors.text.secondary }),
  };
};
