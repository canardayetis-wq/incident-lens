import { Observable } from 'rxjs';
import { LiveMeta, RequestEvent } from './types';

export interface LiveState extends LiveMeta {
  /** Oldest first. */
  events: RequestEvent[];
  /** Why the connection is down, while it is. */
  problem?: string;
}

type Message =
  | {
      type: 'hello';
      epoch: string;
      now: number;
      lastSeq: number;
      /** The server continues after the last event this client saw. */
      resumed: boolean;
      completeSince: number;
      dropped: number;
      events: RequestEvent[];
    }
  | { type: 'events'; lastSeq: number; completeSince: number; dropped: number; events: RequestEvent[] }
  | { type: 'ping'; now: number }
  | { type: 'error'; error: string };

/** The server sends something at least every 5 s. Three missed beats mean a dead connection. */
export const SILENCE_MS = 15_000;
export const MAX_EVENTS = 5_000;
/** Smaller changes of the clock offset are network delay. */
const CLOCK_JUMP_MS = 1_000;
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

/**
 * The request stream of `url`, as a growing list of the latest events.
 *
 * A lost connection is retried for as long as someone is subscribed. The client asks the server to
 * continue after the last event it saw. When some events are lost all the same, `since` moves past
 * them, so a reader never mistakes a gap for silence. The observable fails only when the server
 * refuses the query, because retrying cannot fix that.
 */
export function liveEvents(url: string, params: Record<string, string>): Observable<LiveState> {
  return new Observable((subscriber) => {
    let socket: WebSocket | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let epoch = '';
    let lastSeq = 0;
    let state: LiveState = { events: [], connection: 'reconnecting', clockOffsetMs: 0, since: 0, dropped: 0 };

    const emit = (change: Partial<LiveState>) => {
      state = { ...state, ...change };
      subscriber.next(state);
    };

    const disconnect = () => {
      clearTimeout(silenceTimer);
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        socket.close();
        socket = undefined;
      }
    };

    const retry = (reason: string) => {
      disconnect();
      const delay = RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)];
      // Before emitting: a subscriber that leaves on this state must find the timer to clear.
      retryTimer = setTimeout(connect, delay);
      emit({ connection: 'reconnecting', problem: `${reason} Retrying in ${delay / 1000} s.` });
    };

    const expectMessage = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => retry('The live stream went silent.'), SILENCE_MS);
    };

    const append = (old: RequestEvent[], message: { events: RequestEvent[]; completeSince: number }, since: number) => {
      const all = [...old, ...message.events];
      const cut = Math.max(0, all.length - MAX_EVENTS);
      return {
        events: all.slice(cut),
        since: Math.max(since, message.completeSince, cut ? all[cut - 1].time + 1 : 0),
      };
    };

    const receive = (message: Message) => {
      switch (message.type) {
        case 'hello': {
          attempt = 0;
          epoch = message.epoch;
          lastSeq = message.lastSeq;
          // After a server restart, what happened in between is unknown, so the old events go.
          const { events, since, dropped } = message.resumed ? state : { events: [], since: 0, dropped: 0 };
          emit({
            ...append(events, message, since),
            connection: 'live',
            problem: undefined,
            clockOffsetMs: message.now - Date.now(),
            dropped: dropped + message.dropped,
          });
          break;
        }
        case 'events':
          lastSeq = message.lastSeq;
          emit({ ...append(state.events, message, state.since), dropped: state.dropped + message.dropped });
          break;
        case 'ping': {
          const clockOffsetMs = message.now - Date.now();
          if (Math.abs(clockOffsetMs - state.clockOffsetMs) > CLOCK_JUMP_MS) {
            emit({ clockOffsetMs });
          }
          break;
        }
        case 'error':
          disconnect();
          subscriber.error(new Error(message.error));
      }
    };

    const connect = () => {
      const query = new URLSearchParams(params);
      if (epoch) {
        query.set('epoch', epoch);
        query.set('after', String(lastSeq));
      }
      try {
        socket = new WebSocket(`${url}?${query}`);
      } catch {
        subscriber.error(new Error(`The live stream address is not valid: ${url}`));
        return;
      }
      expectMessage();
      socket.onmessage = (event) => {
        expectMessage();
        let message: Message;
        try {
          message = JSON.parse(event.data);
        } catch {
          retry('The live stream sent something that is not JSON.');
          return;
        }
        receive(message);
      };
      socket.onclose = () =>
        retry(state.connection === 'live' ? 'The live stream was interrupted.' : 'The live stream cannot connect.');
    };

    connect();
    return () => {
      clearTimeout(retryTimer);
      disconnect();
    };
  });
}

/** The WebSocket address of a path Grafana serves over HTTP, also when Grafana runs under a sub-path. */
export function toWebSocketUrl(httpUrl: string): string {
  const url = new URL(httpUrl, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}
