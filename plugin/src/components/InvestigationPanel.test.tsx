import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FieldType, LoadingState, PanelData, dateTime, toDataFrame } from '@grafana/data';
import { IncidentLensPanel } from './IncidentLensPanel';
import { ModelAnswer, ProxyResult } from '../evidence';

const FROM = Date.UTC(2026, 11, 5, 11, 49, 0);
const TO = Date.UTC(2026, 11, 5, 11, 55, 0);
const STEP = 15000;
const times = Array.from({ length: 25 }, (_, i) => FROM + i * STEP);
const ONSET = Date.UTC(2026, 11, 5, 11, 51, 15);
const END = Date.UTC(2026, 11, 5, 11, 53, 0);

function frame(refId: string, route: string, method: string, values: number[]) {
  return toDataFrame({
    refId,
    fields: [
      { name: 'Time', type: FieldType.time, values: times, config: { interval: STEP } },
      { name: 'Value', type: FieldType.number, values, labels: { method, route } },
    ],
  });
}
function endpoint(method: string, route: string, req: number, faulty: boolean) {
  const n = (v: number) => times.map(() => v);
  return [
    frame('req', route, method, n(req)),
    frame(
      'err',
      route,
      method,
      times.map((t) => (faulty && t >= ONSET && t <= END ? 1 : 0))
    ),
    frame('p95', route, method, n(0.02)),
    frame('req_prev', route, method, n(req)),
    frame('err_prev', route, method, n(0)),
    frame('p95_prev', route, method, n(0.02)),
  ];
}

const answer = (over: Partial<ModelAnswer> = {}): ModelAnswer => ({
  verdict: 'incident',
  findings: [
    {
      endpoint: 'POST /api/tasks',
      metric: 'errorRatio',
      from: '2026-12-05T11:51:15Z',
      to: '2026-12-05T11:53:00Z',
      claim: 'Error ratio breached the threshold.',
      evidence_ids: ['E5', 'E7'],
    },
  ],
  follow_up: null,
  ...over,
});
const result = (a: ModelAnswer): ProxyResult => ({
  answer: a,
  usage: { input_tokens: 400, output_tokens: 100 },
  estimated: true,
  provider: 'mock',
  model: 'mock',
  latencyMs: 12,
  fallbackRan: false,
});

function setup(a: ModelAnswer, extra: Record<string, unknown> = {}) {
  const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => result(a) });
  global.fetch = fetchMock as unknown as typeof fetch;
  const timeRange = { from: dateTime(FROM), to: dateTime(TO), raw: { from: 'now-6m', to: 'now' } };
  const data: PanelData = {
    state: LoadingState.Done,
    series: [...endpoint('GET', '/api/tasks', 2, false), ...endpoint('POST', '/api/tasks', 3, true)],
    timeRange,
  };
  const onChangeTimeRange = jest.fn();
  const props = {
    data,
    timeRange,
    timeZone: 'utc',
    width: 800,
    height: 900,
    options: {
      endpoint: '',
      errorRatioThreshold: 0.05,
      p95ThresholdMs: 500,
      trafficChangeThreshold: 1,
      minPoints: 4,
      ...extra,
    },
    onChangeTimeRange,
  } as unknown as React.ComponentProps<typeof IncidentLensPanel>;
  const view = render(<IncidentLensPanel {...props} />);
  // Re-render with another time range, as Grafana does after a refresh or a zoom.
  const moveTo = (from: number, to: number) => {
    const tr = { from: dateTime(from), to: dateTime(to), raw: { from: 'now-6m', to: 'now' } };
    view.rerender(
      <IncidentLensPanel
        {...props}
        timeRange={tr as typeof timeRange}
        data={{ ...data, timeRange: tr as typeof timeRange }}
      />
    );
  };
  return { fetchMock, onChangeTimeRange, moveTo };
}
const click = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Investigate (mock)' }));
  await screen.findByTestId('investigation').catch(() => undefined);
};

describe('AI investigation', () => {
  it('shows verdict, accepted finding with Grafana values, MOCK badge and tokens', async () => {
    setup(answer());
    await click();
    expect(screen.getByText('Verdict: incident')).toBeInTheDocument();
    expect(screen.getByText('MOCK provider · estimated tokens')).toBeInTheDocument();
    expect(screen.getByText(/Tokens: input 400 · output 100 · total 500 · 1 call · 0\.0 s/)).toBeInTheDocument();
    expect(screen.getByText(/Investigated 11:49:00–11:55:00/)).toBeInTheDocument();
    const f = screen.getByTestId('finding-accepted');
    expect(f).toHaveTextContent('Error ratio breached the threshold.');
    expect(f).toHaveTextContent('E5: 0.');
    expect(f).toHaveTextContent('n=');
    expect(screen.getByRole('button', { name: 'Show on chart' })).toBeInTheDocument();
  });

  it('sends only mode, arm and evidence', async () => {
    const { fetchMock } = setup(answer());
    await click();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8787/investigate');
    const body = JSON.parse(init.body);
    expect(Object.keys(body).sort()).toEqual(['arm', 'evidence', 'mode']);
    expect(body.mode).toBe('mock');
    expect(body.arm).toBe('selected');
    expect(init.body).not.toMatch(/api[_-]?key|prompt|system/i);
  });

  it('shows a rejected finding without buttons', async () => {
    const a = answer();
    a.findings[0].evidence_ids = ['E99'];
    setup(a);
    await click();
    expect(screen.getByText('rejected: cites E99, which was not sent')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show on chart' })).toBeNull();
  });

  it('Show on chart selects the endpoint and highlights the Error ratio chart; Zoom pads one step', async () => {
    const { onChangeTimeRange } = setup(answer());
    await click();
    expect(screen.queryByTestId('highlight-Error ratio')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show on chart' }));
    expect(screen.getByTestId('highlight-Error ratio')).toBeInTheDocument();
    expect(screen.queryByTestId('highlight-Requests/s')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom' }));
    expect(onChangeTimeRange).toHaveBeenCalledWith({ from: ONSET - STEP, to: END + STEP });
  });

  it('reports an unreachable proxy', async () => {
    setup(answer());
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    fireEvent.click(screen.getByRole('button', { name: 'Investigate (mock)' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('ai-proxy unreachable at http://localhost:8787/investigate')
    );
  });

  it('flags an unsupported verdict', async () => {
    const a = answer();
    a.findings[0].evidence_ids = ['E99'];
    setup(a);
    await click();
    expect(screen.getByText(/unsupported verdict: incident claimed without accepted findings/)).toBeInTheDocument();
  });

  it('shows a refused follow-up', async () => {
    setup(
      answer({
        follow_up: {
          endpoint: 'GET /nope',
          metric: 'p95',
          from: '2026-12-05T11:50:00Z',
          to: '2026-12-05T11:51:00Z',
          reason: 'more',
        },
      })
    );
    await click();
    expect(screen.getByText(/Follow-up refused: /)).toBeInTheDocument();
  });

  it('lists gaps for insufficient evidence', async () => {
    setup(answer({ verdict: 'insufficient_evidence', findings: [] }));
    await click();
    expect(screen.getByText('Verdict: insufficient evidence')).toBeInTheDocument();
    expect(screen.getByTestId('gaps')).toBeInTheDocument();
  });

  const followUpAsk = answer({
    verdict: 'insufficient_evidence',
    findings: [],
    follow_up: {
      endpoint: 'POST /api/tasks',
      metric: 'errorRatio',
      from: '2026-12-05T11:51:00Z',
      to: '2026-12-05T11:53:30Z',
      reason: 'onset',
    },
  });
  // The ask above is for samples already held only in the summary arm, so the selected arm sends them as detail: use the summary arm.
  const failing = (status: number, body: object) => ({ ok: false, status, json: async () => body });

  it('regression S3-F2: a failed follow-up keeps the first answer and shows known usage as incomplete', async () => {
    const { fetchMock } = setup(followUpAsk, { aiArm: 'summary' });
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => result(followUpAsk) })
      .mockResolvedValueOnce(
        failing(502, { error: 'refusal', usage: { input_tokens: 80, output_tokens: 11 }, providerCalled: true })
      );
    await click();
    expect(await screen.findByText('Follow-up failed: refusal (showing the first answer)')).toBeInTheDocument();
    expect(screen.getByText('Verdict: insufficient evidence')).toBeInTheDocument();
    expect(screen.getByText(/incomplete run/)).toBeInTheDocument();
    expect(screen.getByText(/Tokens: input 480 · output 111 · total 591 · 2 calls/)).toBeInTheDocument();
    expect(screen.queryByText(/with unknown usage/)).toBeNull();
  });

  it('regression S3-F2: a follow-up network failure reports a call with unknown usage', async () => {
    const { fetchMock } = setup(followUpAsk, { aiArm: 'summary' });
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => result(followUpAsk) })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await click();
    expect(await screen.findByText('1 call with unknown usage')).toBeInTheDocument();
    expect(screen.getByText(/Follow-up failed: ai-proxy unreachable/)).toBeInTheDocument();
  });

  it('regression S3-F2: a failed first call shows the error and the known totals', async () => {
    const { fetchMock } = setup(answer());
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(failing(503, { error: 'no credential', usage: null, providerCalled: false }));
    await click();
    expect(await screen.findByRole('alert')).toHaveTextContent('no credential');
    expect(screen.getByText(/incomplete run/)).toBeInTheDocument();
    expect(screen.getByText(/Tokens: input 0 · output 0 · total 0 · 1 call/)).toBeInTheDocument();
    expect(screen.queryByText(/with unknown usage/)).toBeNull();
    expect(screen.queryByText(/^Verdict/)).toBeNull();
  });
});

describe('AI investigation: card roles, earlier windows and the follow-up path', () => {
  it('labels each cited item as support, baseline or context, support first', async () => {
    // E5: whole-window ratio, E6: previous window, E7: detail range of the breach.
    setup(answer({ findings: [{ ...answer().findings[0], evidence_ids: ['E5', 'E6', 'E7'] }] }));
    await click();
    const items = Array.from(screen.getByTestId('finding-accepted').querySelectorAll('li'));
    expect(items.map((li) => [li.textContent?.slice(0, 3), li.getAttribute('data-role')])).toEqual([
      ['E7:', 'support'],
      ['E6:', 'baseline'],
      ['E5:', 'context'],
    ]);
    expect(items[1]).toHaveTextContent('baseline, for comparison');
    expect(items[2]).toHaveTextContent('context: describes a longer range, not this interval');
    expect(items[0].textContent).not.toMatch(/context|baseline/);
  });

  it('flags a result once the panel shows another window, and not before', async () => {
    const { moveTo } = setup(answer());
    await click();
    expect(screen.queryByTestId('investigation-stale')).toBeNull();
    // Within one query step: the same window.
    moveTo(FROM + 10_000, TO + 10_000);
    expect(screen.queryByTestId('investigation-stale')).toBeNull();
    moveTo(FROM + 60_000, TO + 60_000);
    const note = screen.getByTestId('investigation-stale');
    expect(note).toHaveTextContent(
      'Earlier window: the panel now shows 11:50:00–11:56:00. This result covers 11:49:00–11:55:00.'
    );
    expect(screen.getByText(/Investigated 11:49:00–11:55:00/)).toBeInTheDocument();
  });

  it('runs an accepted follow-up: second call with the first answer and new samples, final answer shown, tokens summed', async () => {
    const first = answer({
      follow_up: {
        endpoint: 'POST /api/tasks',
        metric: 'errorRatio',
        from: '2026-12-05T11:51:15Z',
        to: '2026-12-05T11:53:00Z',
        reason: 'locate the onset',
      },
    });
    // The follow-up items continue after E9: eight samples, E10–E17, 11:51:15–11:53:00.
    const final = answer({
      findings: [
        {
          endpoint: 'POST /api/tasks',
          metric: 'errorRatio',
          from: '2026-12-05T11:51:15Z',
          to: '2026-12-05T11:51:30Z',
          claim: 'Errors start at 11:51:15.',
          evidence_ids: ['E10', 'E11'],
        },
      ],
    });
    const { fetchMock } = setup(first);
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => result(first) })
      .mockResolvedValueOnce({ ok: true, json: async () => result(final) });
    await click();
    await waitFor(() => expect(screen.getByText('Follow-up: 1 call, 8 samples added')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(Object.keys(second).sort()).toEqual(['arm', 'evidence', 'followUpEvidence', 'mode', 'previousAnswer']);
    expect(second.previousAnswer.follow_up.reason).toBe('locate the onset');
    expect(second.followUpEvidence).toMatch(/^follow-up evidence:\nE10 \| POST \/api\/tasks \| errorRatio \| detail/);
    expect(screen.getByText(/Tokens: input 800 · output 200 · total 1000 · 2 calls/)).toBeInTheDocument();
    expect(screen.getByText(/evidence: 17 items, 0 gaps/)).toBeInTheDocument();
    const f = screen.getByTestId('finding-accepted');
    expect(f).toHaveTextContent('Errors start at 11:51:15.');
    expect(Array.from(f.querySelectorAll('li')).map((li) => li.getAttribute('data-role'))).toEqual([
      'support',
      'support',
    ]);
    expect(screen.queryByText(/incomplete run/)).toBeNull();
  });

  it("raw arm: labels the request series cited with the error series as the ratio's denominator", async () => {
    const { fetchMock } = setup(answer(), { aiArm: 'raw' });
    // Build the answer from the evidence the panel sends, since raw IDs depend on the series order.
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
      const ev: string = JSON.parse(init.body).evidence;
      const id = (re: RegExp) =>
        ev
          .split('\n')
          .find((l) => re.test(l))!
          .split(' | ')[0];
      const err = id(/^E\d+ \| POST \/api\/tasks \| errorRatio \| current .* series err /);
      const req = id(/^E\d+ \| POST \/api\/tasks \| traffic \| current .* series req /);
      const a = answer({
        findings: [
          {
            endpoint: 'POST /api/tasks',
            metric: 'errorRatio',
            from: '2026-12-05T11:51:15Z',
            to: '2026-12-05T11:53:00Z',
            claim: 'At 11:52:00 one of 3 requests per second failed.',
            evidence_ids: [err, req],
          },
        ],
      });
      return { ok: true, json: async () => result(a) };
    });
    await click();
    const items = Array.from(screen.getByTestId('finding-accepted').querySelectorAll('li'));
    expect(items.map((li) => li.getAttribute('data-role'))).toEqual(['support', 'denominator']);
    expect(items[1]).toHaveTextContent("request rate, the ratio's denominator");
  });
});
