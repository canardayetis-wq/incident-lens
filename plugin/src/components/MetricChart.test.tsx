import React from 'react';
import { render, screen } from '@testing-library/react';
import { dateTime } from '@grafana/data';
import { MetricChart, fmtTime } from './MetricChart';

// 2026-12-05 11:49:00 UTC, the start of the recorded incident window.
const T = Date.UTC(2026, 11, 5, 11, 49, 0);
const pts = (vals: number[]) => vals.map((v, i) => ({ t: T + i * 15000, v }));

// review stage 2 finding 3: chart times follow the dashboard time zone; titles show the real peak.
describe('regression F3: time zone and peak label', () => {
  it('formats in the dashboard time zone', () => {
    expect(fmtTime(T, 'utc')).toBe('11:49:00');
    expect(fmtTime(T, 'Europe/Istanbul')).toBe('14:49:00');
    expect(fmtTime(T, 'browser')).toBe(dateTime(T).format('HH:mm:ss'));
  });

  it('renders UTC axis labels when the dashboard is in UTC', () => {
    render(
      <MetricChart title="p95 latency" unit="ms" from={T} to={T + 360000} current={pts([21, 33])} previous={[]} threshold={500} timeZone="utc" />
    );
    expect(screen.getByText('11:49:00')).toBeInTheDocument();
    expect(screen.getByText('11:55:00')).toBeInTheDocument();
  });

  it('labels the observed peak separately from the scale (threshold 500 ms, peak 33 ms)', () => {
    render(
      <MetricChart title="p95 latency" unit="ms" from={T} to={T + 360000} current={pts([21, 33])} previous={[]} threshold={500} timeZone="utc" />
    );
    const chart = screen.getByTestId('chart-p95 latency');
    expect(chart).toHaveTextContent('p95 latency · peak 33 ms · scale 0–500 ms');
  });

  it('says "no samples" instead of a peak when the current window is empty', () => {
    render(<MetricChart title="Error ratio" unit="%" from={T} to={T + 60000} current={[]} previous={[]} threshold={5} timeZone="utc" />);
    expect(screen.getByTestId('chart-Error ratio')).toHaveTextContent('Error ratio · no samples · scale 0–5 %');
  });
});

describe('highlight band', () => {
  const base = { title: 'Error ratio', unit: '%', from: T, to: T + 360000, current: pts([1, 2]), previous: [], timeZone: 'utc' as const };

  it('is drawn only when the prop is set', () => {
    const { rerender } = render(<MetricChart {...base} />);
    expect(screen.queryByTestId('highlight-Error ratio')).toBeNull();
    rerender(<MetricChart {...base} highlight={{ from: T + 60000, to: T + 120000 }} />);
    expect(screen.getByTestId('highlight-Error ratio')).toBeInTheDocument();
  });

  it('is at least 4 px wide when from equals to', () => {
    render(<MetricChart {...base} highlight={{ from: T + 60000, to: T + 60000 }} />);
    expect(Number(screen.getByTestId('highlight-Error ratio').getAttribute('width'))).toBeGreaterThanOrEqual(4);
  });
});
