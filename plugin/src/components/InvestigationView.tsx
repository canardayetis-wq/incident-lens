import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { TimeZone } from '@grafana/schema';
import { Button, useStyles2 } from '@grafana/ui';
import { CheckedFinding, EvidenceItem, Investigation, fmtValue, renderGap } from '../evidence';
import { fmtTime } from './MetricChart';

export interface InvestigationState {
  inv: Investigation;
  from: number;
  to: number;
}

interface Props {
  state: InvestigationState;
  /** The panel's current time range, to flag a result that covers an earlier window. */
  panelFrom?: number;
  panelTo?: number;
  timeZone?: TimeZone;
  onShow: (f: CheckedFinding) => void;
  onZoom: (f: CheckedFinding) => void;
}

const VERDICTS: Record<string, string> = {
  incident: 'Verdict: incident',
  no_incident: 'Verdict: no incident',
  insufficient_evidence: 'Verdict: insufficient evidence',
  unsupported_verdict: 'Warning: unsupported verdict: incident claimed without accepted findings',
};

const range = (a: number, b: number, tz?: TimeZone) => `${fmtTime(a, tz)}–${fmtTime(b, tz)}`;

const cited = (i: EvidenceItem, tz?: TimeZone) =>
  `${i.id}: ${fmtValue(i.value, i.unit)} · n=${i.points}/${i.applicable} · ${i.window} ${range(i.from, i.to, tz)}`;

/** How a cited item relates to the finding (docs/EVIDENCE.md, Validation). */
type Role = 'support' | 'denominator' | 'baseline' | 'context';
const roleOf = (f: CheckedFinding, i: EvidenceItem): Role =>
  f.support.some((x) => x.id === i.id)
    ? 'support'
    : (f.denominator ?? []).some((x) => x.id === i.id)
      ? 'denominator'
      : f.baseline.some((x) => x.id === i.id)
        ? 'baseline'
        : 'context';
const ROLE_NOTE: Record<Role, string> = {
  support: '',
  denominator: " · request rate, the ratio's denominator",
  baseline: ' · baseline, for comparison',
  context: ' · context: describes a longer range, not this interval',
};
const ROLE_ORDER: Record<Role, number> = { support: 0, denominator: 1, baseline: 2, context: 3 };

export const InvestigationView: React.FC<Props> = ({ state, panelFrom, panelTo, timeZone, onShow, onZoom }) => {
  const styles = useStyles2(getStyles);
  const { inv } = state;
  const t = inv.totals;
  const mock = t.estimated || inv.calls.some((c) => c.result?.provider === 'mock');
  const last = [...inv.calls].reverse().find((c) => c.result)?.result;
  const browser = inv.mode === 'browser' || inv.calls.some((c) => c.result?.provider === 'webllm');
  const speeds = inv.calls
    .map((c) => c.result?.runtime)
    .filter((r): r is NonNullable<typeof r> => !!r && r.prefillTokensPerS !== undefined);
  const fu = inv.followUp;
  const final = inv.final;
  const fuLine =
    fu.status === 'accepted'
      ? `Follow-up: 1 call, ${fu.items.length} samples added`
      : fu.status === 'refused'
        ? `Follow-up refused: ${fu.reason}`
        : fu.status === 'failed'
          ? `Follow-up failed: ${fu.reason} (showing the first answer)`
          : null;

  // A shift of more than one query step means the panel no longer shows the investigated window.
  const tol = inv.doc.stepMs;
  const stale =
    panelFrom !== undefined &&
    panelTo !== undefined &&
    (Math.abs(panelFrom - state.from) > tol || Math.abs(panelTo - state.to) > tol);

  return (
    <div data-testid="investigation">
      <div className={styles.muted}>Investigated {range(state.from, state.to, timeZone)}</div>
      {stale && (
        <div className={styles.warn} data-testid="investigation-stale">
          Earlier window: the panel now shows {range(panelFrom!, panelTo!, timeZone)}. This result covers{' '}
          {range(state.from, state.to, timeZone)}. Investigate again to update it.
        </div>
      )}
      {inv.status === 'failed' && (
        <div className={styles.bad} role="alert">
          {inv.error ?? 'investigation failed'}
        </div>
      )}
      {final && (
        <div className={final.verdictState === 'unsupported_verdict' ? styles.warn : styles.verdict}>
          {VERDICTS[final.verdictState]}
        </div>
      )}
      {!t.complete && <div className={styles.warn}>incomplete run: not scored</div>}
      {t.unresolvedCalls > 0 && (
        <div className={styles.warn}>
          {t.unresolvedCalls} call{t.unresolvedCalls === 1 ? '' : 's'} with unknown usage
        </div>
      )}
      {last && (
        <div>
          {mock ? (
            <span className={styles.badge}>MOCK provider · estimated tokens</span>
          ) : browser ? (
            <span className={styles.browserBadge} data-testid="browser-provider">
              Browser model · {last.model} · WebGPU in this tab · runtime token counts
            </span>
          ) : (
            <span>
              {last.model} · effort {last.effort ?? 'n/a'}
            </span>
          )}
        </div>
      )}
      {t.fallbackRan && <div className={styles.warn}>Warning: fallback model answered; excluded from comparison</div>}
      <div className={styles.muted}>
        Tokens: input {t.input} · output {t.output} · total {t.total} · {t.calls} call{t.calls === 1 ? '' : 's'} ·{' '}
        {(t.latencyMs / 1000).toFixed(1)} s
      </div>
      {speeds.length > 0 && (
        <div className={styles.muted} data-testid="browser-speed">
          {speeds
            .map(
              (r, i) =>
                `call ${i + 1}: prefill ${Math.round(r.prefillTokensPerS ?? 0)} tok/s, decode ${Math.round(r.decodeTokensPerS ?? 0)} tok/s`
            )
            .join(' · ')}
        </div>
      )}
      <div className={styles.muted}>
        evidence: {inv.doc.items.length} items, {inv.doc.gaps.length} gaps
      </div>
      {fuLine && <div className={fu.status === 'failed' ? styles.warn : styles.muted}>{fuLine}</div>}

      {final?.verdictState === 'insufficient_evidence' && (
        <ul className={styles.list} data-testid="gaps">
          {inv.doc.gaps.map((g, i) => (
            <li key={i}>{renderGap(g)}</li>
          ))}
        </ul>
      )}

      <div className={styles.findings}>
        {(final?.findings ?? []).map((f, idx) =>
          f.status === 'accepted' ? (
            <div key={idx} className={styles.finding} data-testid="finding-accepted">
              <div className={styles.strong}>
                {f.endpoint} · {f.metric} · {f.range ? range(f.range.from, f.range.to, timeZone) : `${f.from}–${f.to}`}
              </div>
              <div>{f.claim}</div>
              <ul className={styles.list}>
                {[...f.cited]
                  .sort((a, b) => ROLE_ORDER[roleOf(f, a)] - ROLE_ORDER[roleOf(f, b)])
                  .map((i) => {
                    const role = roleOf(f, i);
                    return (
                      <li key={i.id} data-role={role} className={role === 'context' ? styles.context : undefined}>
                        {cited(i, timeZone)}
                        {ROLE_NOTE[role]}
                      </li>
                    );
                  })}
              </ul>
              {f.unsupportedNumbers.length > 0 && (
                <div className={styles.warn}>
                  Warning: numbers not found in the evidence: {f.unsupportedNumbers.join(', ')}
                </div>
              )}
              <div className={styles.buttons}>
                <Button size="sm" variant="secondary" onClick={() => onShow(f)}>
                  Show on chart
                </Button>
                <Button size="sm" variant="secondary" onClick={() => onZoom(f)}>
                  Zoom
                </Button>
              </div>
            </div>
          ) : (
            <div key={idx} className={styles.rejected} data-testid="finding-rejected">
              <div>
                {f.endpoint} · {f.metric}: {f.claim}
              </div>
              <div>rejected: {f.reason}</div>
            </div>
          )
        )}
      </div>
    </div>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  muted: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
  verdict: css({ fontWeight: theme.typography.fontWeightMedium }),
  bad: css({ color: theme.colors.error.text }),
  warn: css({ color: theme.colors.warning.text }),
  strong: css({ fontWeight: theme.typography.fontWeightMedium }),
  context: css({ color: theme.colors.text.secondary, fontStyle: 'italic' }),
  badge: css({
    display: 'inline-block',
    padding: theme.spacing(0, 1),
    borderRadius: theme.shape.radius.default,
    background: theme.colors.warning.transparent,
    border: `1px solid ${theme.colors.warning.border}`,
    color: theme.colors.warning.text,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  browserBadge: css({
    display: 'inline-block',
    padding: theme.spacing(0, 1),
    borderRadius: theme.shape.radius.default,
    background: theme.colors.primary.transparent,
    border: `1px solid ${theme.colors.primary.border}`,
    color: theme.colors.primary.text,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  list: css({
    margin: theme.spacing(0.5, 0),
    paddingLeft: theme.spacing(2),
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  findings: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1), marginTop: theme.spacing(1) }),
  finding: css({
    padding: theme.spacing(1),
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
  }),
  rejected: css({
    padding: theme.spacing(1),
    border: `1px dashed ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    opacity: 0.55,
  }),
  buttons: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(1) }),
});
