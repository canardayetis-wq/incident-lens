import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { DataFrame, LoadingState, PanelData, dateTime } from '@grafana/data';
import { liveFrame } from '../datasource/frames';
import { LiveState } from '../datasource/stream';
import { STUDENT_NAME } from '../student';
import { LiveRequestsPanel } from './LiveRequestsPanel';

const NOW = 1_700_000_100_000;
const event = (seq: number, ago: number, status = 200, route = '/api/tasks') => ({
  seq,
  time: NOW - ago,
  method: 'POST',
  route,
  status,
  durationMs: 12,
  injected: false,
});
const frame = (events: LiveState['events'], o: Partial<LiveState> = {}) =>
  liveFrame({ events, connection: 'live', clockOffsetMs: 0, since: 1, dropped: 0, ...o }, 'A');

const onChangeTimeRange = jest.fn();
function panel(series: DataFrame[], data: Partial<PanelData> = {}) {
  const timeRange = { from: dateTime(NOW - 1), to: dateTime(NOW), raw: { from: 'now-1m', to: 'now' } };
  const props = {
    data: { state: LoadingState.Streaming, series, timeRange, ...data },
    width: 900,
    height: 400,
    timeZone: 'utc',
    options: { windowSec: 60, errorRatioThreshold: 0.05, showFeed: true },
    onChangeTimeRange,
  } as unknown as React.ComponentProps<typeof LiveRequestsPanel>;
  return <LiveRequestsPanel {...props} />;
}
const stat = (label: string) => screen.getByTestId(`live-${label}`).textContent;
const feed = () => within(screen.getByRole('table', { name: 'Latest requests' }));

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  onChangeTimeRange.mockReset();
});
afterEach(() => jest.useRealTimers());

describe('LiveRequestsPanel', () => {
  it('shows the name, the connection, the numbers and the newest request first', () => {
    render(panel([frame([event(1, 3000), event(2, 2000, 201), event(3, 1000, 500)])]));
    expect(screen.getByText(`Live Requests · ${STUDENT_NAME}`)).toBeInTheDocument();
    expect(screen.getByText('LIVE')).toBeInTheDocument();
    expect(stat('Errors')).toBe('Errors 33.3%');
    expect(feed().getAllByRole('row')[0]).toHaveTextContent('500');
  });

  it('opens an error burst in the dashboard time range, and only above the threshold', () => {
    const { rerender } = render(panel([frame([event(1, 1000)])]));
    expect(screen.queryByRole('button', { name: /Zoom to errors/ })).not.toBeInTheDocument();
    rerender(panel([frame([event(1, 1000), event(2, 500, 500)])]));
    fireEvent.click(screen.getByRole('button', { name: /Zoom to errors/ }));
    expect(onChangeTimeRange).toHaveBeenCalledWith({ from: NOW - 180_000, to: NOW });
  });

  it('filters by endpoint and by errors', () => {
    render(panel([frame([event(1, 3000), event(2, 2000, 500), event(3, 1000, 200, '/health')])]));
    fireEvent.click(screen.getByRole('button', { name: 'POST /api/tasks' }));
    expect(feed().getAllByRole('row')).toHaveLength(2);
    expect(stat('Errors')).toBe('Errors 50.0%');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Errors only' }));
    expect(feed().getAllByRole('row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show all endpoints' }));
    expect(stat('Errors')).toBe('Errors 33.3%');
  });

  it('holds still while paused and counts what it missed', () => {
    const { rerender } = render(panel([frame([event(1, 1000)])]));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    act(() => jest.advanceTimersByTime(5000));
    rerender(panel([frame([event(1, 1000), event(2, -4000, 500)])]));
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
    expect(feed().getAllByRole('row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Resume (1 new)' }));
    expect(feed().getAllByRole('row')).toHaveLength(2);
  });

  it('continues at the present after a long pause', () => {
    render(panel([frame([event(1, 1000, 500)])]));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    act(() => jest.advanceTimersByTime(120_000));
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.queryByRole('button', { name: /Zoom to errors/ })).not.toBeInTheDocument();
    expect(screen.getByText('No requests in the last 60 s.')).toBeInTheDocument();
  });

  it('moves the window on when no request arrives', () => {
    render(panel([frame([event(1, 1000)])]));
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByText('No requests in the last 60 s.')).toBeInTheDocument();
  });

  it('follows the server clock, not the browser clock', () => {
    const serverEvents = [event(1, -3_600_000 + 1000)];
    render(panel([frame(serverEvents, { clockOffsetMs: 3_600_000 })]));
    expect(screen.getByText(/· 1 request$/)).toBeInTheDocument();
  });

  it('says when a part of the window was not received', () => {
    const { rerender } = render(panel([frame([event(1, 1000)], { since: NOW - 20_000 })]));
    expect(screen.getByRole('note')).toHaveTextContent('Partial: no data for 40 s of this window');
    rerender(panel([frame([event(1, 1000)], { since: NOW - 60_000 })]));
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('keeps the last known window while the connection is down', () => {
    const { rerender } = render(panel([frame([event(1, 1000)])]));
    rerender(panel([frame([event(1, 1000)], { connection: 'reconnecting' })]));
    act(() => jest.advanceTimersByTime(120_000));
    expect(screen.getByText('RECONNECTING')).toBeInTheDocument();
    expect(screen.getByText(/· 1 request$/)).toBeInTheDocument();
  });

  it('shows one live query and says so when there are more', () => {
    render(panel([frame([event(1, 1000), event(2, 500, 500)]), frame([event(2, 500, 500)])]));
    expect(stat('Errors')).toBe('Errors 50.0%');
    expect(screen.getByRole('note')).toHaveTextContent('Only query A is shown');
  });

  it('asks for a live query, and shows the error of a failed one', () => {
    const { rerender } = render(panel([{ ...frame([event(1, 1000)]), meta: {} }]));
    expect(screen.getByRole('status')).toHaveTextContent('needs a "Live stream" query');
    rerender(panel([], { errors: [{ message: 'The live stream cannot connect.' }] }));
    expect(screen.getByRole('status')).toHaveTextContent('The live stream cannot connect.');
  });
});
