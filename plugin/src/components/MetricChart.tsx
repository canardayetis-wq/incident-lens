import React, { useRef, useState } from 'react';
import { GrafanaTheme2, dateTimeFormat } from '@grafana/data';
import { TimeZone } from '@grafana/schema';
import { useTheme2 } from '@grafana/ui';
import { Point } from '../analysis';

interface Props {
  title: string;
  unit: string;
  from: number;
  to: number;
  current: Point[];
  previous: Point[];
  threshold?: number;
  /** Translucent band over [from, to] (ms epoch), e.g. the range of an AI finding. */
  highlight?: { from: number; to: number };
  /** The dashboard time zone (PanelProps.timeZone), so axis labels match Grafana's own. */
  timeZone?: TimeZone;
  onChangeTimeRange?: (range: { from: number; to: number }) => void;
  /** Drawing size in CSS pixels. Without it the chart scales a 600×110 drawing to the available width. */
  width?: number;
  height?: number;
}

const DEFAULT_W = 600;
const DEFAULT_H = 110;
const PAD = { l: 8, r: 8, t: 16, b: 16 };

export function fmtTime(ms: number, timeZone?: TimeZone): string {
  return dateTimeFormat(ms, { timeZone, format: 'HH:mm:ss' });
}

const fmtNum = (v: number) => String(Number(v.toPrecision(3)));

export function colors(theme: GrafanaTheme2) {
  return {
    current: theme.visualization.getColorByName('blue'),
    previous: theme.colors.text.secondary,
    threshold: theme.colors.error.main,
  };
}

export const MetricChart: React.FC<Props> = ({
  title,
  unit,
  from,
  to,
  current,
  previous,
  threshold,
  highlight,
  timeZone,
  onChangeTimeRange,
  width,
  height,
}) => {
  // A pixel-sized drawing keeps labels at their real size in a narrow panel.
  const W = Math.max(Math.round(width ?? DEFAULT_W), 160);
  const H = Math.max(Math.round(height ?? DEFAULT_H), 80);
  const theme = useTheme2();
  const c = colors(theme);
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);

  const span = Math.max(to - from, 1);
  const all = [...current, ...previous].map((p) => p.v);
  const maxV = Math.max(...all, threshold ?? 0, 0) || 1;
  // The observed peak of the current window, not the scale (which may be the threshold).
  const inRange = current.filter((p) => p.t >= from && p.t <= to).map((p) => p.v);
  const peak = inRange.length ? `peak ${fmtNum(Math.max(...inRange))} ${unit}` : 'no samples';
  const x = (t: number) => PAD.l + ((t - from) / span) * (W - PAD.l - PAD.r);
  const y = (v: number) => H - PAD.b - (v / maxV) * (H - PAD.t - PAD.b);
  const path = (pts: Point[]) =>
    pts
      .filter((p) => p.t >= from && p.t <= to)
      .map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`)
      .join(' ');

  const frac = (clientX: number): number => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) {
      return 0;
    }
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const finish = () => {
    if (drag && onChangeTimeRange) {
      const lo = Math.min(drag.a, drag.b);
      const hi = Math.max(drag.a, drag.b);
      if (hi - lo > 0.01) {
        onChangeTimeRange({ from: Math.round(from + lo * span), to: Math.round(from + hi * span) });
      }
    }
    setDrag(null);
  };

  const label = { fill: theme.colors.text.secondary, fontSize: 10 };
  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      role="img"
      aria-label={`${title} chart`}
      data-testid={`chart-${title}`}
      style={{ display: 'block', cursor: 'crosshair', userSelect: 'none', maxHeight: height ? undefined : 160 }}
      onMouseDown={(e) => {
        const f = frac(e.clientX);
        setDrag({ a: f, b: f });
      }}
      onMouseMove={(e) => drag && setDrag({ a: drag.a, b: frac(e.clientX) })}
      onMouseUp={finish}
      onMouseLeave={() => setDrag(null)}
    >
      <rect x={0} y={0} width={W} height={H} fill="transparent" />
      <line x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} stroke={theme.colors.border.weak} />
      <text x={PAD.l} y={11} {...label}>
        {title} · {peak} · scale 0–{fmtNum(maxV)} {unit}
      </text>
      <text x={PAD.l} y={H - 3} {...label}>
        {fmtTime(from, timeZone)}
      </text>
      <text x={W - PAD.r} y={H - 3} textAnchor="end" {...label}>
        {fmtTime(to, timeZone)}
      </text>
      {highlight && (
        <rect
          data-testid={`highlight-${title}`}
          x={Math.min(x(highlight.from), W - PAD.r - 4)}
          y={PAD.t - 4}
          width={Math.max(x(highlight.to) - x(highlight.from), 4)}
          height={H - PAD.t - PAD.b + 4}
          fill={theme.colors.warning.main}
          opacity={0.2}
        />
      )}
      {threshold !== undefined && (
        <line
          data-testid="threshold-line"
          x1={PAD.l}
          x2={W - PAD.r}
          y1={y(threshold)}
          y2={y(threshold)}
          stroke={c.threshold}
          strokeWidth={1}
          strokeDasharray="2 3"
        />
      )}
      {previous.length > 0 && (
        <path d={path(previous)} fill="none" stroke={c.previous} strokeWidth={1.5} strokeDasharray="5 4" />
      )}
      <path d={path(current)} fill="none" stroke={c.current} strokeWidth={1.8} />
      {drag && (
        <rect
          x={PAD.l + Math.min(drag.a, drag.b) * (W - PAD.l - PAD.r)}
          y={PAD.t - 4}
          width={Math.abs(drag.b - drag.a) * (W - PAD.l - PAD.r)}
          height={H - PAD.t - PAD.b + 4}
          fill={c.current}
          opacity={0.2}
        />
      )}
    </svg>
  );
};
