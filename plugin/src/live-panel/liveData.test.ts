import { createDataFrame } from '@grafana/data';
import { LiveEvent, burstRange, readLive, summarize } from './liveData';

const NOW = 1_700_000_100_000;
const event = (ago: number, status = 200, route = '/a', durationMs = 10): LiveEvent => ({
  time: NOW - ago,
  method: 'GET',
  route,
  status,
  durationMs,
});

describe('readLive', () => {
  const live = { connection: 'live', clockOffsetMs: 0, since: 1, dropped: 0 };
  const frame = (refId: string, times: number[], custom?: object) =>
    createDataFrame({
      refId,
      meta: { custom },
      fields: [
        { name: 'time', values: times },
        ...['method', 'route'].map((name) => ({ name, values: times.map(() => 'x') })),
        ...['status', 'durationMs'].map((name) => ({ name, values: times.map(() => 1) })),
      ],
    });

  it('reads one live query and never adds up two, which can hold the same request', () => {
    const data = readLive([frame('A', [1]), frame('B', [2, 4], { live }), frame('C', [4], { live })]);
    expect(data).toMatchObject({ refId: 'B', ignored: 1, meta: live });
    expect(data?.events.map((e) => e.time)).toEqual([2, 4]);
  });

  it('refuses stored rows, which do not say how complete they are', () => {
    expect(readLive([frame('A', [1])])).toBeNull();
    expect(readLive([])).toBeNull();
  });
});

describe('summarize', () => {
  it('counts only the window, and puts every counted request in a bar', () => {
    const s = summarize([event(60_000), event(59_999), event(1), event(0, 500), event(-1)], NOW, 60);
    expect([s.requests, s.errors, s.errorRatio, s.perSecond]).toEqual([3, 1, 1 / 3, 0.05]);
    expect(s.bars.reduce((n, b) => n + b.ok + b.errors, 0)).toBe(3);
    expect(s.firstError).toBe(NOW);
  });

  it('keeps a request in the same bar while the window moves', () => {
    const barOf = (now: number) => summarize([event(5_500)], now, 60).bars.find((b) => b.ok)?.from;
    expect(barOf(NOW + 300)).toBe(barOf(NOW));
    expect(barOf(NOW + 999)).toBe(barOf(NOW));
  });

  it('has no ratio and no p95 without requests', () => {
    expect(summarize([], NOW, 60)).toMatchObject({ requests: 0, errorRatio: null, p95Ms: null, perSecond: 0 });
  });

  it('computes only from the covered part of the window, and says how long that is', () => {
    const s = summarize([event(20_000, 500), event(1), event(2)], NOW, 60, NOW - 10_000);
    expect(s).toMatchObject({ requests: 2, errors: 0, perSecond: 0.2, coveredSec: 10 });
    expect(summarize([], NOW, 60, NOW - 90_000).coveredSec).toBe(60);
    expect(summarize([event(1)], NOW, 60, NOW - 250).perSecond).toBeNull();
  });

  it('lists failing endpoints first', () => {
    const s = summarize([event(1), event(2), event(3, 503, '/b', 70)], NOW, 60);
    expect(s.endpoints).toEqual([
      { endpoint: 'GET /b', requests: 1, errors: 1, p95Ms: 70 },
      { endpoint: 'GET /a', requests: 2, errors: 0, p95Ms: 10 },
    ]);
  });
});

it('burstRange keeps traffic before the burst and at least three minutes', () => {
  expect(burstRange(NOW - 10_000, NOW)).toEqual({ from: NOW - 180_000, to: NOW });
  expect(burstRange(NOW - 290_000, NOW)).toEqual({ from: NOW - 350_000, to: NOW });
});
