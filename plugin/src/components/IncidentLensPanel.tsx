import React, { useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, PanelProps } from '@grafana/data';
import { Button, Combobox, ComboboxOption, RadioButtonGroup, useStyles2 } from '@grafana/ui';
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
import { Arm, CheckedFinding, ProviderMode, evidenceFor, investigate, prepareAnalysis, proxyCall } from '../evidence';
import {
  BROWSER_MODEL,
  BROWSER_SETTINGS,
  BrowserSupport,
  LoadedModel,
  browserCall,
  checkBrowserSupport,
  loadBrowserModel,
  loadedBrowserModel,
  promptTooLarge,
} from '../evidence/browser';
import { MetricChart } from './MetricChart';
import { InvestigationView, InvestigationState } from './InvestigationView';

interface Highlight {
  endpoint: string;
  metric: string;
  from: number;
  to: number;
}

type Props = PanelProps<PanelOptions>;
type MetricKey = 'traffic' | 'errorRatio' | 'p95';

/** Below this panel width the panel switches to its compact layout. */
export const COMPACT_WIDTH = 640;

/** The layout for the panel's own size (not the browser window's). */
export function layoutFor(width: number | undefined, height: number | undefined) {
  const w = width ?? 800;
  const h = height ?? 700;
  const compact = w < COMPACT_WIDTH;
  return {
    compact,
    // One chart in a compact panel: give it what the height allows, within reason.
    chartHeight: compact ? Math.round(Math.min(220, Math.max(110, h * 0.3))) : undefined,
    chartWidth: compact ? Math.max(w - 24, 160) : undefined,
  };
}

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

const PROVIDERS: Array<{ label: string; value: ProviderMode; description: string }> = [
  { label: 'Mock', value: 'mock', description: 'Deterministic answer, estimated tokens, no model' },
  { label: 'Browser model', value: 'browser', description: `${BROWSER_MODEL} on WebGPU in this browser tab` },
  {
    label: 'Server (Claude)',
    value: 'live',
    description: 'Claude through the local ai-proxy (needs a credential there)',
  },
];
const ARMS: Array<{ label: string; value: Arm }> = [
  { label: 'selected', value: 'selected' },
  { label: 'summary', value: 'summary' },
  { label: 'raw', value: 'raw' },
];
const METRIC_TABS: Array<{ label: string; value: MetricKey }> = [
  { label: 'Requests/s', value: 'traffic' },
  { label: 'Error ratio', value: 'errorRatio' },
  { label: 'p95', value: 'p95' },
];

interface BrowserState {
  phase: 'checking' | 'unsupported' | 'idle' | 'loading' | 'ready' | 'error';
  support?: BrowserSupport;
  progress?: number;
  text?: string;
  loaded?: Pick<LoadedModel, 'model' | 'loadMs' | 'fromCache'>;
  error?: string;
}

/** What an investigation run leaves for export (Download result) and for the browser evaluation (scripts/browser-eval). */
export interface InvestigationRecord {
  kind: 'incident-lens-investigation';
  startedAt: string;
  wallMs: number;
  provider: ProviderMode;
  arm: Arm;
  panel: { from: number; to: number; width?: number; height?: number; layout: 'compact' | 'wide' };
  browser?: {
    model: string;
    settings: typeof BROWSER_SETTINGS;
    adapter?: string;
    loadMs: number;
    fromCache: boolean;
    prefillChunk: LoadedModel['prefillChunk'];
  };
  investigation: InvestigationState['inv'];
}

declare global {
  interface Window {
    __incidentLens?: { last?: InvestigationRecord; runs: InvestigationRecord[] };
  }
}

function publish(record: InvestigationRecord) {
  const w = window;
  w.__incidentLens = { last: record, runs: [...(w.__incidentLens?.runs ?? []), record] };
  w.dispatchEvent(new CustomEvent('incidentlens:investigation', { detail: record }));
}

function download(record: InvestigationRecord) {
  const blob = new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `incident-lens-${record.provider}-${record.arm}-${record.startedAt.replace(/[:.]/g, '-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const IncidentLensPanel: React.FC<Props> = ({
  data,
  options,
  timeRange,
  timeZone,
  onChangeTimeRange,
  width,
  height,
}) => {
  const styles = useStyles2(getStyles);
  const layout = layoutFor(width, height);
  const [override, setOverride] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<InvestigationState | null>(null);
  const [record, setRecord] = useState<InvestigationRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [provider, setProvider] = useState<ProviderMode>(options?.aiMode ?? 'mock');
  const [arm, setArm] = useState<Arm>(options?.aiArm ?? 'selected');
  const [chartMetric, setChartMetric] = useState<MetricKey | null>(null);
  const [browser, setBrowser] = useState<BrowserState>(() => {
    const l = loadedBrowserModel();
    return l ? { phase: 'ready', loaded: l } : { phase: 'checking' };
  });

  // Check WebGPU once the browser provider is chosen; an already loaded model stays ready.
  useEffect(() => {
    if (provider !== 'browser' || browser.phase !== 'checking') {
      return;
    }
    let live = true;
    checkBrowserSupport().then((support) => {
      if (live) {
        setBrowser((b) => ({
          ...b,
          support,
          phase: support.ok ? (loadedBrowserModel() ? 'ready' : 'idle') : 'unsupported',
        }));
      }
    });
    return () => {
      live = false;
    };
  }, [provider, browser.phase]);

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
    <div className={layout.compact ? styles.headerCompact : styles.header}>
      Incident Lens · {STUDENT_NAME}
    </div>
  );
  const layoutId = layout.compact ? 'layout-compact' : 'layout-wide';

  if (!cmp || !selected) {
    return (
      <div className={styles.wrapper} data-testid={layoutId}>
        {header}
        <div className={styles.empty}>No data for the selected time range</div>
      </div>
    );
  }

  const aiUrl = options?.aiProxyUrl || 'http://localhost:8787/investigate';

  const loadModel = async (): Promise<LoadedModel | null> => {
    setBrowser((b) => ({ ...b, phase: 'loading', progress: 0, text: 'Starting the WebGPU runtime', error: undefined }));
    try {
      const l = await loadBrowserModel((p) => setBrowser((b) => ({ ...b, progress: p.progress, text: p.text })));
      setBrowser((b) => ({ ...b, phase: 'ready', loaded: l }));
      return l;
    } catch (e) {
      setBrowser((b) => ({
        ...b,
        phase: 'error',
        error: `Model loading failed: ${e instanceof Error ? e.message : String(e)}`,
      }));
      return null;
    }
  };

  const run = async () => {
    if (stepMs === null) {
      return;
    }
    const doc = evidenceFor(arm, prepared, from, to);
    if (!doc) {
      return;
    }
    if (provider === 'browser') {
      const tooLarge = promptTooLarge({ evidence: doc.text });
      if (tooLarge) {
        setResult(null);
        setError(tooLarge.charAt(0).toUpperCase() + tooLarge.slice(1));
        return;
      }
    }
    setRunning(true);
    setError(null);
    try {
      let call = proxyCall(aiUrl);
      let loaded: LoadedModel | null = null;
      if (provider === 'browser') {
        const support = browser.support ?? (await checkBrowserSupport());
        if (!support.ok) {
          setBrowser((b) => ({ ...b, support, phase: 'unsupported' }));
          return;
        }
        loaded = loadedBrowserModel() ?? (await loadModel());
        if (!loaded) {
          return;
        }
        // Another panel on the page may have loaded the model; show it as ready here too.
        const l = loaded;
        setBrowser((b) => ({ ...b, phase: 'ready', loaded: l }));
        call = browserCall(l.engine, l.model);
      }
      const startedAt = new Date();
      const t0 = performance.now();
      const inv = await investigate(doc, grouped, provider, call);
      const rec: InvestigationRecord = {
        kind: 'incident-lens-investigation',
        startedAt: startedAt.toISOString(),
        wallMs: performance.now() - t0,
        provider,
        arm,
        panel: { from, to, width, height, layout: layout.compact ? 'compact' : 'wide' },
        ...(loaded
          ? {
              browser: {
                model: loaded.model,
                settings: BROWSER_SETTINGS,
                adapter: browser.support?.adapter,
                loadMs: loaded.loadMs,
                fromCache: loaded.fromCache,
                prefillChunk: loaded.prefillChunk,
              },
            }
          : {}),
        investigation: inv,
      };
      setResult({ inv, from, to });
      setRecord(rec);
      setHighlight(null);
      publish(rec);
    } catch (e) {
      setResult(null);
      // Provider failures are recorded calls; anything caught here is an unexpected error, shown as it is.
      setError(`Investigation failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const showFinding = (f: CheckedFinding) => {
    setOverride(f.endpoint);
    if (METRIC_TABS.some((m) => m.value === f.metric)) {
      setChartMetric(f.metric as MetricKey);
    }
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
  const breaching = comparisons.filter((c) => c.status === 'breach');

  const charts: Record<MetricKey, React.ComponentProps<typeof MetricChart>> = {
    traffic: { title: 'Requests/s', unit: 'req/s', from, to, current: g?.req ?? [], previous: g?.req_prev ?? [] },
    errorRatio: {
      title: 'Error ratio',
      unit: '%',
      from,
      to,
      current: scale(errorRatioSeries(g?.req, g?.err), 100),
      previous: scale(errorRatioSeries(g?.req_prev, g?.err_prev), 100),
      threshold: opts.errorRatioThreshold * 100,
    },
    p95: {
      title: 'p95 latency',
      unit: 'ms',
      from,
      to,
      current: scale(g?.p95, 1000),
      previous: scale(g?.p95_prev, 1000),
      threshold: opts.p95ThresholdMs,
    },
  };
  const chart = (m: MetricKey, size?: { width?: number; height?: number }) => (
    <MetricChart
      key={m}
      {...charts[m]}
      highlight={hl(m)}
      timeZone={timeZone}
      onChangeTimeRange={onChangeTimeRange}
      width={size?.width}
      height={size?.height}
    />
  );
  // Compact: one chart. Default to the user's pick, else the first breached metric, else the error ratio.
  const shownMetric: MetricKey =
    chartMetric ?? (['errorRatio', 'p95', 'traffic'] as MetricKey[]).find((m) => breached(m)) ?? 'errorRatio';

  const notices = (
    <>
      {!stepTrusted && (
        <div className={styles.notice} data-testid="step-untrusted">
          Query step unknown{stepMs !== null ? ` (inferred ${num(stepMs / 1000)} s)` : ''}: coverage not verified, no
          full-window evidence
        </div>
      )}
      {cmp.status === 'insufficient' && cmp.current.traffic.points < opts.minPoints && (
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
    </>
  );

  const picker = (
    <div className={styles.selector}>
      <span>Endpoint</span>
      <div className={layout.compact ? styles.selectCompact : styles.select}>
        <Combobox
          id="incident-lens-endpoint"
          aria-label="Endpoint"
          options={options_}
          value={selected}
          onChange={(v) => setOverride(v.value)}
        />
      </div>
    </div>
  );

  const browserBlocked = provider === 'browser' && (browser.phase === 'unsupported' || browser.phase === 'loading');
  const ai = (
    <>
      <div className={styles.sectionTitle}>AI investigation</div>
      <div className={styles.ai}>
        <div className={styles.controls}>
          <RadioButtonGroup
            size="sm"
            aria-label="AI provider"
            options={PROVIDERS}
            value={provider}
            onChange={(v) => setProvider(v)}
            disabled={running}
          />
          <RadioButtonGroup
            size="sm"
            aria-label="Evidence method"
            options={ARMS}
            value={arm}
            onChange={(v) => setArm(v)}
            disabled={running}
          />
          <Button size="sm" onClick={run} disabled={running || stepMs === null || browserBlocked}>
            {stepMs === null ? 'query step unknown' : running ? 'Investigating…' : `Investigate (${provider})`}
          </Button>
        </div>
        {provider === 'browser' && (
          <BrowserStatus state={browser} styles={styles} onLoad={loadModel} disabled={running} />
        )}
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
        {record && (
          <div>
            <Button size="sm" variant="secondary" fill="text" icon="download-alt" onClick={() => download(record)}>
              Download result (JSON)
            </Button>
          </div>
        )}
      </div>
    </>
  );

  if (layout.compact) {
    return (
      <div className={styles.wrapper} data-testid={layoutId}>
        {header}
        <div
          className={breaching.length ? styles.statusBreach : styles.statusOk}
          data-testid="incident-status"
          role="status"
        >
          {breaching.length
            ? `Incident: ${breaching.length} of ${endpoints.length} endpoints breach`
            : `No breach on ${endpoints.length} endpoints`}
        </div>
        {picker}
        {notices}
        <div className={styles.summary} data-testid="compact-summary">
          <Metric styles={styles} label="req/s" value={show(cmp.current.traffic, num)} breach={breached('traffic')} />
          <Metric
            styles={styles}
            label="errors"
            value={show(cmp.current.errorRatio, pct)}
            breach={breached('errorRatio')}
          />
          <Metric styles={styles} label="p95" value={show(cmp.current.p95, ms)} breach={breached('p95')} />
          <span className={styles.muted}>{compareText(cmp, 'errorRatio', pct, ppChange)}</span>
        </div>
        {ai}
        <div className={styles.chartTabs}>
          <RadioButtonGroup
            size="sm"
            aria-label="Chart metric"
            options={METRIC_TABS}
            value={shownMetric}
            onChange={(v) => setChartMetric(v)}
            fullWidth
          />
        </div>
        <div className={styles.charts} data-testid="compact-chart">
          {chart(shownMetric, { width: layout.chartWidth, height: layout.chartHeight })}
        </div>
        <div className={styles.sectionTitle}>Endpoints</div>
        <ul className={styles.endpointList}>
          {comparisons.map((c) => (
            <li key={c.endpoint}>
              <button
                type="button"
                data-testid={`row-${c.endpoint}`}
                aria-pressed={c.endpoint === selected}
                className={c.endpoint === selected ? styles.endpointSelected : styles.endpoint}
                onClick={() => setOverride(c.endpoint)}
              >
                <span className={styles.endpointName}>{c.endpoint}</span>
                <span className={c.status === 'breach' ? styles.bad : styles.muted}>
                  {c.status}
                  {c.breaches.length ? ` · ${c.breaches.map((b) => b.metric).join(', ')}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className={styles.wrapper} data-testid={layoutId}>
      {header}
      {picker}
      {notices}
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
          sub={compareText(cmp, 'errorRatio', pct, ppChange)}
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

      {ai}

      <div className={styles.charts}>{(['traffic', 'errorRatio', 'p95'] as MetricKey[]).map((m) => chart(m))}</div>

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

const BrowserStatus: React.FC<{
  state: BrowserState;
  styles: ReturnType<typeof getStyles>;
  onLoad: () => void;
  disabled: boolean;
}> = ({ state, styles, onLoad, disabled }) => {
  const s = state;
  const where = `${BROWSER_MODEL} runs in this browser tab on WebGPU. The evidence never leaves the browser.`;
  return (
    <div className={styles.browser} data-testid="browser-status" data-phase={s.phase}>
      <span className={styles.browserBadge}>BROWSER MODEL · live inference</span>
      {s.phase === 'checking' && <div className={styles.muted}>Checking WebGPU…</div>}
      {s.phase === 'unsupported' && (
        <div className={styles.bad} role="alert">
          Browser model unavailable: {s.support?.reason}
        </div>
      )}
      {s.phase === 'idle' && (
        <div className={styles.browserRow}>
          <span className={styles.muted}>
            {where} The first load downloads about 2 GB of model files, which the browser then caches.
            {s.support?.adapter ? ` GPU: ${s.support.adapter}.` : ''}
          </span>
          <Button size="sm" variant="secondary" onClick={onLoad} disabled={disabled}>
            Load model
          </Button>
        </div>
      )}
      {s.phase === 'loading' && (
        <div>
          <progress className={styles.progress} max={1} value={s.progress ?? 0} aria-label="Model loading progress" />
          <div className={styles.muted}>
            Loading {BROWSER_MODEL}: {Math.round((s.progress ?? 0) * 100)}% · {s.text}
          </div>
        </div>
      )}
      {s.phase === 'ready' && s.loaded && (
        <div className={styles.muted} data-testid="browser-ready">
          {where} Model ready: loaded in {(s.loaded.loadMs / 1000).toFixed(1)} s
          {s.loaded.fromCache ? ' from the browser cache' : ' (downloaded)'}
          {s.support?.adapter ? ` · GPU ${s.support.adapter}` : ''}.
        </div>
      )}
      {s.phase === 'error' && (
        <div className={styles.browserRow}>
          <span className={styles.bad} role="alert">
            {s.error}
          </span>
          <Button size="sm" variant="secondary" onClick={onLoad} disabled={disabled}>
            Retry loading
          </Button>
        </div>
      )}
    </div>
  );
};

const ppChange = (c: number, p: number) => `${((c - p) * 100).toFixed(1)} pp`;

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

const Metric: React.FC<{ styles: ReturnType<typeof getStyles>; label: string; value: string; breach: boolean }> = ({
  styles,
  label,
  value,
  breach,
}) => (
  <span className={breach ? styles.metricBreach : styles.metric} data-breach={breach} data-testid={`metric-${label}`}>
    {label} <b>{value}</b>
    {breach ? ' ▲' : ''}
  </span>
);

const getStyles = (theme: GrafanaTheme2) => {
  const card = {
    flex: '1 1 160px',
    minWidth: 0,
    padding: theme.spacing(1),
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
  };
  const status = {
    padding: theme.spacing(0.5, 1),
    borderRadius: theme.shape.radius.default,
    marginBottom: theme.spacing(1),
    fontWeight: theme.typography.fontWeightMedium,
  };
  const metric = {
    padding: theme.spacing(0, 0.75),
    borderRadius: theme.shape.radius.default,
    border: `1px solid ${theme.colors.border.weak}`,
    whiteSpace: 'nowrap' as const,
  };
  const endpoint = {
    display: 'flex',
    justifyContent: 'space-between',
    gap: theme.spacing(1),
    width: '100%',
    padding: theme.spacing(0.5, 1),
    border: 'none',
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    background: 'transparent',
    color: theme.colors.text.primary,
    textAlign: 'left' as const,
    cursor: 'pointer',
    fontSize: theme.typography.bodySmall.fontSize,
  };
  return {
    wrapper: css({ height: '100%', overflowX: 'hidden', overflowY: 'auto', padding: theme.spacing(1) }),
    header: css({
      fontSize: theme.typography.h5.fontSize,
      fontWeight: theme.typography.fontWeightBold,
      marginBottom: theme.spacing(1),
    }),
    headerCompact: css({
      fontSize: theme.typography.body.fontSize,
      fontWeight: theme.typography.fontWeightBold,
      marginBottom: theme.spacing(0.5),
      overflowWrap: 'anywhere',
    }),
    empty: css({ color: theme.colors.text.secondary }),
    notice: css({
      color: theme.colors.warning.text,
      marginBottom: theme.spacing(1),
    }),
    selector: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), marginBottom: theme.spacing(1) }),
    select: css({ flex: '1 1 auto', maxWidth: 320, minWidth: 160 }),
    selectCompact: css({ flex: '1 1 auto', minWidth: 0 }),
    ai: css({
      display: 'flex',
      flexDirection: 'column',
      gap: theme.spacing(0.5),
      marginBottom: theme.spacing(1),
      minWidth: 0,
    }),
    controls: css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: theme.spacing(1) }),
    browser: css({
      display: 'flex',
      flexDirection: 'column',
      gap: theme.spacing(0.5),
      padding: theme.spacing(0.5, 1),
      borderLeft: `3px solid ${theme.colors.primary.border}`,
      background: theme.colors.background.secondary,
    }),
    browserBadge: css({
      alignSelf: 'flex-start',
      padding: theme.spacing(0, 1),
      borderRadius: theme.shape.radius.default,
      background: theme.colors.primary.transparent,
      border: `1px solid ${theme.colors.primary.border}`,
      color: theme.colors.primary.text,
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: theme.typography.fontWeightMedium,
    }),
    browserRow: css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: theme.spacing(1) }),
    progress: css({ width: '100%', height: 8 }),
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
    statusBreach: css({
      ...status,
      color: theme.colors.error.text,
      background: theme.colors.error.transparent,
      border: `1px solid ${theme.colors.error.border}`,
    }),
    statusOk: css({ ...status, color: theme.colors.success.text, border: `1px solid ${theme.colors.border.weak}` }),
    summary: css({
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: theme.spacing(0.5),
      marginBottom: theme.spacing(1),
      fontSize: theme.typography.bodySmall.fontSize,
    }),
    metric: css(metric),
    metricBreach: css({
      ...metric,
      color: theme.colors.error.text,
      border: `1px solid ${theme.colors.error.border}`,
      background: theme.colors.error.transparent,
    }),
    chartTabs: css({ marginBottom: theme.spacing(0.5) }),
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
    endpointList: css({ listStyle: 'none', margin: 0, padding: 0 }),
    endpoint: css({ ...endpoint, '&:hover': { background: theme.colors.action.hover } }),
    endpointSelected: css({ ...endpoint, background: theme.colors.action.selected }),
    endpointName: css({ overflowWrap: 'anywhere', minWidth: 0 }),
    bad: css({ color: theme.colors.error.text }),
    muted: css({ color: theme.colors.text.secondary }),
  };
};
