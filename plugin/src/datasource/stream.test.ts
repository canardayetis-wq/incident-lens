import { firstValueFrom } from 'rxjs';
import { LiveState, MAX_EVENTS, SILENCE_MS, liveEvents, toWebSocketUrl } from './stream';
import { RequestEvent } from './types';

/** Stands in for the browser's WebSocket. The tests play the server. */
class FakeSocket {
  static all: FakeSocket[] = [];
  static get last() {
    return FakeSocket.all[FakeSocket.all.length - 1];
  }
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  close() {
    this.closed = true;
  }
  send(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const event = (seq: number, status = 200): RequestEvent => ({
  seq,
  time: 1000 + seq,
  method: 'GET',
  route: '/api/tasks',
  status,
  durationMs: 1,
  injected: false,
});
const hello = (o: object = {}) => ({
  type: 'hello',
  epoch: 'e1',
  now: Date.now() + 2000,
  lastSeq: 1,
  resumed: false,
  completeSince: 500,
  dropped: 0,
  events: [event(1)],
  ...o,
});

describe('liveEvents', () => {
  const realSocket = global.WebSocket;
  let states: LiveState[];
  let error: Error | undefined;
  const start = (params = {}) =>
    liveEvents('ws://x/stream', params).subscribe({ next: (s) => states.push(s), error: (e) => (error = e) });
  const last = () => states[states.length - 1];

  beforeEach(() => {
    jest.useFakeTimers();
    global.WebSocket = FakeSocket as unknown as typeof WebSocket;
    FakeSocket.all = [];
    states = [];
    error = undefined;
  });
  afterEach(() => {
    global.WebSocket = realSocket;
    jest.useRealTimers();
  });

  it('starts with the history and appends what arrives', () => {
    const sub = start({ status: '5xx' });
    expect(FakeSocket.last.url).toBe('ws://x/stream?status=5xx');
    FakeSocket.last.send(hello());
    FakeSocket.last.send({ type: 'events', lastSeq: 3, completeSince: 0, dropped: 0, events: [event(2), event(3)] });
    expect(last()).toMatchObject({ connection: 'live', since: 500, clockOffsetMs: 2000, dropped: 0 });
    expect(last().events.map((e) => e.seq)).toEqual([1, 2, 3]);
    sub.unsubscribe();
    expect(FakeSocket.last.closed).toBe(true);
  });

  it('reconnects and asks to continue after the last event, also one its filter hid', () => {
    const sub = start();
    FakeSocket.last.send(hello());
    FakeSocket.last.send({ type: 'events', lastSeq: 7, completeSince: 0, dropped: 0, events: [event(2)] });
    FakeSocket.last.onclose?.();
    expect(last()).toMatchObject({ connection: 'reconnecting', problem: expect.stringContaining('interrupted') });
    expect(last().events).toHaveLength(2);
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    expect(FakeSocket.last.url).toContain('epoch=e1&after=7');
    FakeSocket.last.send(hello({ lastSeq: 8, resumed: true, completeSince: 0, events: [event(8)] }));
    expect(last()).toMatchObject({ connection: 'live', problem: undefined, dropped: 0, since: 500 });
    expect(last().events.map((e) => e.seq)).toEqual([1, 2, 8]);
    sub.unsubscribe();
  });

  it('moves `since` past events that the server or this client had to drop', () => {
    const sub = start();
    FakeSocket.last.send(hello());
    FakeSocket.last.send({ type: 'events', lastSeq: 9, completeSince: 1005, dropped: 3, events: [event(9)] });
    expect(last()).toMatchObject({ since: 1005, dropped: 3 });
    const many = Array.from({ length: MAX_EVENTS }, (_, i) => event(10 + i));
    FakeSocket.last.send({ type: 'events', lastSeq: 9 + MAX_EVENTS, completeSince: 0, dropped: 0, events: many });
    expect(last().events).toHaveLength(MAX_EVENTS);
    expect(last().since).toBe(event(9).time + 1);
    sub.unsubscribe();
  });

  it('starts over after a server restart, because the time in between is unknown', () => {
    const sub = start();
    FakeSocket.last.send(hello({ dropped: 2, events: [event(1, 500), event(2, 500)] }));
    FakeSocket.last.onclose?.();
    jest.advanceTimersByTime(1000);
    FakeSocket.last.send(hello({ epoch: 'e2', completeSince: 5000, events: [event(1)] }));
    expect(last()).toMatchObject({ connection: 'live', since: 5000, dropped: 0 });
    expect(last().events).toEqual([event(1)]);
    sub.unsubscribe();
  });

  it('passes on a clock jump from a ping, but not network delay', () => {
    const sub = start();
    FakeSocket.last.send(hello({ now: Date.now() }));
    const count = states.length;
    FakeSocket.last.send({ type: 'ping', now: Date.now() + 100 });
    expect(states).toHaveLength(count);
    FakeSocket.last.send({ type: 'ping', now: Date.now() + 60_000 });
    expect(last().clockOffsetMs).toBe(60_000);
    sub.unsubscribe();
  });

  it('leaves no retry behind for a subscriber that stops at the first failure', async () => {
    const first = firstValueFrom(liveEvents('ws://x/stream', {}));
    FakeSocket.last.onclose?.();
    expect((await first).problem).toContain('cannot connect');
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('waits longer after each failure, and stops when nobody listens', () => {
    const sub = start();
    for (const delay of [1000, 2000, 4000]) {
      FakeSocket.last.onclose?.();
      const before = FakeSocket.all.length;
      jest.advanceTimersByTime(delay - 1);
      expect(FakeSocket.all).toHaveLength(before);
      jest.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(before + 1);
    }
    FakeSocket.last.onclose?.();
    const count = FakeSocket.all.length;
    sub.unsubscribe();
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(count);
  });

  it('treats a silent connection as dead, and a ping as life', () => {
    const sub = start();
    FakeSocket.last.send(hello());
    jest.advanceTimersByTime(SILENCE_MS - 1);
    FakeSocket.last.send({ type: 'ping', now: 0 });
    jest.advanceTimersByTime(SILENCE_MS - 1);
    expect(last().connection).toBe('live');
    jest.advanceTimersByTime(1);
    expect(last()).toMatchObject({ connection: 'reconnecting', problem: expect.stringContaining('silent') });
    sub.unsubscribe();
  });

  it('fails without a retry when the server refuses the query', () => {
    start();
    FakeSocket.last.send({ type: 'error', error: 'status must be …' });
    expect(error?.message).toBe('status must be …');
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

it('toWebSocketUrl keeps the host and a Grafana sub-path', () => {
  expect(toWebSocketUrl('/grafana/api/x')).toBe('ws://localhost/grafana/api/x');
  expect(toWebSocketUrl('https://g.example/api/x')).toBe('wss://g.example/api/x');
});
