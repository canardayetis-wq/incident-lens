import { render, screen, userEvent } from 'spec/helpers/testing-library';
import IncidentLensChart, { clock, duration } from '../src/IncidentLensChart';
import { analyze } from '../src/analysis';
import { IncidentLensChartProps } from '../src/types';

const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);
const S = 30_000;
const analysis = analyze(
  [
    { time: T0, endpoint: 'POST /api/tasks', requests: 30, errors: 0 },
    { time: T0 + S, endpoint: 'POST /api/tasks', requests: 30, errors: 30 },
    { time: T0, endpoint: 'GET /api/tasks', requests: 30, errors: 0 },
    { time: T0 + S, endpoint: 'GET /api/tasks', requests: 30, errors: 0 },
  ],
  { threshold: 0.05, minRequests: 5, stepMs: S },
);

const props = (over: Partial<IncidentLensChartProps> = {}): IncidentLensChartProps => ({
  width: 900,
  height: 400,
  analysis,
  threshold: 0.05,
  minRequests: 5,
  timeLabel: 'ts',
  filterColumn: 'endpoint',
  selected: [],
  emitCrossFilters: true,
  setDataMask: jest.fn(),
  rowCount: 4,
  rowLimit: 10000,
  problem: null,
  ...over,
});

test('formats UTC clock times and durations', () => {
  expect(clock(T0 + S)).toBe('10:00:30');
  expect(clock(T0, true)).toBe('2026-12-18 10:00:00');
  expect([duration(30_000), duration(90_000), duration(3_600_000), duration(5_400_000)]).toEqual([
    '30 s',
    '1 min 30 s',
    '1 h',
    '1 h 30 min',
  ]);
});

test('shows the name, the rule and the incident', () => {
  render(<IncidentLensChart {...props()} />);
  expect(screen.getByText(/Developed by Can Arda Yetiş/)).toBeInTheDocument();
  expect(screen.getByText(/Error ratio above 5.0% in 30 s buckets with at least 5 requests/)).toBeInTheDocument();
  expect(
    screen.getByText(/10:00:30–10:01:00 UTC \(30 s\): 30 of 30 requests failed \(100.0%\), peak 100.0% at 10:00:30/),
  ).toBeInTheDocument();
  const rows = screen.getAllByRole('row');
  expect(rows[1]).toHaveTextContent('POST /api/tasks breach');
  expect(rows[2]).toHaveTextContent('GET /api/tasks ok');
  expect(screen.getAllByRole('img')).toHaveLength(2);
});

test('clicking an endpoint sets a cross-filter, clicking it again clears it', () => {
  const setDataMask = jest.fn();
  const { rerender } = render(<IncidentLensChart {...props({ setDataMask })} />);
  userEvent.click(screen.getByText('POST /api/tasks', { selector: 'td' }));
  expect(setDataMask).toHaveBeenLastCalledWith({
    extraFormData: { filters: [{ col: 'endpoint', op: 'IN', val: ['POST /api/tasks'] }] },
    filterState: { value: ['POST /api/tasks'], selectedValues: ['POST /api/tasks'], label: 'POST /api/tasks' },
  });
  rerender(<IncidentLensChart {...props({ setDataMask, selected: ['POST /api/tasks'] })} />);
  userEvent.click(screen.getByText('POST /api/tasks', { selector: 'td' }));
  expect(setDataMask).toHaveBeenLastCalledWith({
    extraFormData: { filters: [] },
    filterState: { value: null, selectedValues: null, label: undefined },
  });
});

test('no cross-filter when the dashboard turned it off', () => {
  const setDataMask = jest.fn();
  render(<IncidentLensChart {...props({ setDataMask, emitCrossFilters: false })} />);
  userEvent.click(screen.getByText('GET /api/tasks', { selector: 'td' }));
  expect(setDataMask).not.toHaveBeenCalled();
});

test('notices: setting problem, row limit, no data, no incident', () => {
  const { rerender } = render(<IncidentLensChart {...props({ problem: 'Choose the endpoint column.' })} />);
  expect(screen.getByText('Choose the endpoint column.')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();

  rerender(<IncidentLensChart {...props({ rowCount: 10000 })} />);
  expect(screen.getByText(/row limit \(10000\) cut the result/)).toBeInTheDocument();

  rerender(<IncidentLensChart {...props({ analysis: analyze([], { threshold: 0.05, minRequests: 5 }) })} />);
  expect(screen.getByText('No requests in this time range.')).toBeInTheDocument();

  const calm = analyze([{ time: T0, endpoint: 'GET /api/tasks', requests: 30, errors: 0 }], {
    threshold: 0.05,
    minRequests: 5,
  });
  rerender(<IncidentLensChart {...props({ analysis: calm })} />);
  expect(screen.getByText(/No incident/)).toBeInTheDocument();

  // Review finding 7: 4 of 4 failed with a minimum of 5 is not judged, so it must not read as calm.
  const few = analyze([{ time: T0, endpoint: 'POST /api/tasks', requests: 4, errors: 4 }], {
    threshold: 0.05,
    minRequests: 5,
  });
  rerender(<IncidentLensChart {...props({ analysis: few })} />);
  expect(screen.queryByText(/No incident/)).not.toBeInTheDocument();
  expect(screen.getByText(/Not judged: no bucket has 5 or more requests/)).toBeInTheDocument();
});

test('names calendar buckets by their calendar length', () => {
  const jan = Date.UTC(2026, 0, 1);
  const monthly = analyze(
    [0, 1, 2].map(i => ({ time: Date.UTC(2026, i, 1), endpoint: 'POST /api/tasks', requests: 10, errors: 5 })),
    { threshold: 0.05, minRequests: 5, months: 1 },
  );
  render(<IncidentLensChart {...props({ analysis: monthly })} />);
  expect(screen.getByText(/in 1 month buckets/)).toBeInTheDocument();
  // Review: the same day of the month in another month needs its date.
  expect(screen.getByText(/2026-01-01 00:00:00–2026-04-01 00:00:00 UTC \(90 d\)/)).toBeInTheDocument();
  expect(monthly.incidents).toHaveLength(1);
  expect(monthly.from).toBe(jan);
});

test('lists the six newest incidents first and counts the earlier ones', () => {
  // Eight one-bucket incidents, each separated by a calm bucket.
  const rows = Array.from({ length: 16 }, (_, k) => ({
    time: T0 + k * S,
    endpoint: 'POST /api/tasks',
    requests: 10,
    errors: k % 2 === 0 ? 5 : 0,
  }));
  render(<IncidentLensChart {...props({ analysis: analyze(rows, { threshold: 0.05, minRequests: 5, stepMs: S }) })} />);
  const items = screen.getAllByRole('listitem').map(li => li.textContent ?? '');
  expect(items).toHaveLength(7);
  expect(items[0]).toContain(clock(T0 + 14 * S));
  expect(items[5]).toContain(clock(T0 + 4 * S));
  expect(items[6]).toMatch(/2 earlier incident\(s\) not listed/);
});

test('compact layout moves the timeline under each row', () => {
  render(<IncidentLensChart {...props({ width: 420 })} />);
  expect(screen.queryByText(/Requests \(grey\) and errors \(red\)/)).not.toBeInTheDocument();
  expect(screen.getAllByRole('img')).toHaveLength(2);
  expect(screen.getAllByRole('row')).toHaveLength(5); // header + 2 endpoints × 2 rows
});
