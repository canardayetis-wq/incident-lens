import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FieldType, LoadingState, PanelData, dateTime, toDataFrame } from '@grafana/data';
import { COMPACT_WIDTH, IncidentLensPanel, layoutFor } from './IncidentLensPanel';
import { STUDENT_NAME } from '../student';
import { ModelAnswer } from '../evidence';
import * as browser from '../evidence/browser';

jest.mock('../evidence/browser', () => {
  const actual = jest.requireActual('../evidence/browser');
  return {
    ...actual,
    checkBrowserSupport: jest.fn(),
    loadBrowserModel: jest.fn(),
    loadedBrowserModel: jest.fn(() => null),
    promptTooLarge: jest.fn(actual.promptTooLarge),
  };
});
const mocked = browser as jest.Mocked<typeof browser>;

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

const answer: ModelAnswer = {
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
};

function engine() {
  const create = jest.fn(async () => ({
    model: browser.BROWSER_MODEL,
    choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 1200,
      completion_tokens: 90,
      extra: { prefill_tokens_per_s: 230, decode_tokens_per_s: 14 },
    },
  }));
  return { create, engine: { resetChat: jest.fn(async () => undefined), chat: { completions: { create } } } };
}

function renderPanel(width: number, height = 700, options: Record<string, unknown> = {}) {
  const fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
  const timeRange = { from: dateTime(FROM), to: dateTime(TO), raw: { from: 'now-6m', to: 'now' } };
  const data: PanelData = {
    state: LoadingState.Done,
    series: [...endpoint('GET', '/api/tasks', 2, false), ...endpoint('POST', '/api/tasks', 3, true)],
    timeRange,
  };
  const props = {
    data,
    timeRange,
    timeZone: 'utc',
    width,
    height,
    options: {
      endpoint: '',
      errorRatioThreshold: 0.05,
      p95ThresholdMs: 500,
      trafficChangeThreshold: 1,
      minPoints: 4,
      ...options,
    },
    onChangeTimeRange: jest.fn(),
  } as unknown as React.ComponentProps<typeof IncidentLensPanel>;
  const view = render(<IncidentLensPanel {...props} />);
  const resize = (w: number, h = height) => view.rerender(<IncidentLensPanel {...props} width={w} height={h} />);
  return { fetchMock, resize };
}

beforeEach(() => {
  mocked.checkBrowserSupport.mockResolvedValue({ ok: true, adapter: 'apple metal-3' });
  mocked.loadedBrowserModel.mockReturnValue(null);
  mocked.loadBrowserModel.mockReset();
  mocked.promptTooLarge.mockImplementation(jest.requireActual('../evidence/browser').promptTooLarge);
});

describe('browser model provider in the panel', () => {
  it('shows the WebGPU check, then a Load model button with the download notice', async () => {
    renderPanel(900);
    fireEvent.click(screen.getByLabelText('Browser model'));
    await waitFor(() => expect(screen.getByTestId('browser-status')).toHaveAttribute('data-phase', 'idle'));
    expect(
      screen.getByText(/runs in this browser tab on WebGPU\. The evidence never leaves the browser\./)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load model' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Investigate (browser)' })).toBeEnabled();
  });

  it('explains an unsupported browser and disables Investigate', async () => {
    mocked.checkBrowserSupport.mockResolvedValue({ ok: false, reason: 'WebGPU is not available in this browser.' });
    renderPanel(900);
    fireEvent.click(screen.getByLabelText('Browser model'));
    expect(
      await screen.findByText('Browser model unavailable: WebGPU is not available in this browser.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Investigate (browser)' })).toBeDisabled();
    // Mock mode stays available.
    fireEvent.click(screen.getByLabelText('Mock'));
    expect(screen.getByRole('button', { name: 'Investigate (mock)' })).toBeEnabled();
  });

  it('shows loading progress, then a load error with Retry', async () => {
    let fail: (e: Error) => void = () => undefined;
    mocked.loadBrowserModel.mockImplementation((onProgress) => {
      onProgress?.({ progress: 0.42, text: 'Fetching param cache[26/62]' });
      return new Promise((_, reject) => (fail = reject));
    });
    renderPanel(900);
    fireEvent.click(screen.getByLabelText('Browser model'));
    fireEvent.click(await screen.findByRole('button', { name: 'Load model' }));
    expect(await screen.findByText(/42% · Fetching param cache\[26\/62\]/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Investigate (browser)' })).toBeDisabled();
    await act(async () => fail(new Error('Out of memory')));
    expect(screen.getByText('Model loading failed: Out of memory')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry loading' })).toBeInTheDocument();
  });

  it('investigates in the browser: no request to the ai-proxy, runtime tokens, accepted finding, Show on chart', async () => {
    const { engine: e, create } = engine();
    mocked.loadBrowserModel.mockResolvedValue({
      engine: e as never,
      model: browser.BROWSER_MODEL,
      loadMs: 9000,
      fromCache: true,
      prefillChunk: { compiled: 1024, applied: 256 },
    });
    const events: unknown[] = [];
    window.addEventListener('incidentlens:investigation', (ev) => events.push((ev as CustomEvent).detail));
    const { fetchMock } = renderPanel(900, 700, { aiMode: 'browser', aiArm: 'selected' });
    await waitFor(() => expect(screen.getByTestId('browser-status')).toHaveAttribute('data-phase', 'idle'));
    fireEvent.click(screen.getByRole('button', { name: 'Investigate (browser)' }));
    await screen.findByTestId('investigation');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('browser-provider')).toHaveTextContent(`Browser model · ${browser.BROWSER_MODEL}`);
    expect(screen.getByText(/Tokens: input 1200 · output 90 · total 1290 · 1 call/)).toBeInTheDocument();
    expect(screen.getByTestId('browser-speed')).toHaveTextContent('call 1: prefill 230 tok/s, decode 14 tok/s');
    expect(screen.getByTestId('browser-ready')).toHaveTextContent('loaded in 9.0 s from the browser cache');
    expect(screen.queryByText(/MOCK/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show on chart' }));
    expect(screen.getByTestId('highlight-Error ratio')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download result/ })).toBeInTheDocument();
    const rec = events[events.length - 1] as {
      provider: string;
      arm: string;
      browser: { loadMs: number; settings: unknown };
      investigation: { doc: { arm: string } };
    };
    expect(rec.provider).toBe('browser');
    expect(rec.arm).toBe('selected');
    expect(rec.investigation.doc.arm).toBe('selected');
    expect(rec.browser.loadMs).toBe(9000);
    expect(rec.browser.settings).toEqual(browser.BROWSER_SETTINGS);
  });

  // Self-review 1.3 (engineer finding 2): oversized evidence is refused in the panel before the model loads.
  it('regression 1.3.2: refuses evidence too large for the browser model before loading it', async () => {
    const { engine: e, create } = engine();
    mocked.loadBrowserModel.mockResolvedValue({
      engine: e as never,
      model: browser.BROWSER_MODEL,
      loadMs: 1,
      fromCache: true,
      prefillChunk: { compiled: 1024, applied: 256 },
    });
    mocked.promptTooLarge.mockReturnValue('evidence too large for the browser model: about 40,000 prompt tokens');
    renderPanel(900, 700, { aiMode: 'browser', aiArm: 'raw' });
    await waitFor(() => expect(screen.getByTestId('browser-status')).toHaveAttribute('data-phase', 'idle'));
    fireEvent.click(screen.getByRole('button', { name: 'Investigate (browser)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Evidence too large for the browser model: about 40,000 prompt tokens'
    );
    expect(mocked.promptTooLarge).toHaveBeenCalledWith({ evidence: expect.stringContaining('E1') });
    expect(mocked.loadBrowserModel).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByTestId('investigation')).toBeNull();
  });

  it('the evidence method selector picks the arm sent to the model', async () => {
    const { engine: e, create } = engine();
    mocked.loadedBrowserModel.mockReturnValue({
      engine: e as never,
      model: browser.BROWSER_MODEL,
      loadMs: 1,
      fromCache: true,
      prefillChunk: { compiled: 1024, applied: 256 },
    });
    const events: Array<{ arm: string; investigation: { doc: { arm: string; text: string } } }> = [];
    window.addEventListener('incidentlens:investigation', (ev) => events.push((ev as CustomEvent).detail));
    renderPanel(900, 700, { aiMode: 'browser' });
    fireEvent.click(screen.getByLabelText('summary'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Investigate (browser)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Investigate (browser)' }));
    await screen.findByTestId('investigation');
    const rec = events[events.length - 1];
    expect(rec.arm).toBe('summary');
    expect(rec.investigation.doc.arm).toBe('summary');
    const user = ((create.mock.calls[0] as unknown[])[0] as { messages: Array<{ content: string }> }).messages[1]
      .content;
    expect(user).toBe(`Evidence:\n${rec.investigation.doc.text}`);
  });
});

describe('layout follows the panel size', () => {
  it('chooses compact below the threshold width and sizes the single chart from the height', () => {
    expect(layoutFor(COMPACT_WIDTH - 1, 600)).toMatchObject({
      compact: true,
      chartWidth: COMPACT_WIDTH - 25,
      chartHeight: 180,
    });
    expect(layoutFor(COMPACT_WIDTH, 600).compact).toBe(false);
    expect(layoutFor(400, 200).chartHeight).toBe(110);
    expect(layoutFor(400, 2000).chartHeight).toBe(220);
  });

  it('wide: three cards, three charts and the endpoint table', () => {
    renderPanel(900);
    expect(screen.getByTestId('layout-wide')).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: /chart$/ })).toHaveLength(3);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Chart metric' })).toBeNull();
  });

  it('compact: name, incident status, compact summary, one chart with a metric switcher, endpoint list', () => {
    renderPanel(420, 600);
    expect(screen.getByTestId('layout-compact')).toBeInTheDocument();
    expect(screen.getByText(`Incident Lens · ${STUDENT_NAME}`)).toBeInTheDocument();
    expect(screen.getByTestId('incident-status')).toHaveTextContent('Incident: 1 of 2 endpoints breach');
    expect(screen.getByTestId('metric-errors')).toHaveAttribute('data-breach', 'true');
    expect(screen.queryByRole('table')).toBeNull();
    // One chart, the breached metric first, drawn at the panel's pixel size.
    const charts = screen.getAllByRole('img', { name: /chart$/ });
    expect(charts).toHaveLength(1);
    expect(charts[0]).toHaveAttribute('aria-label', 'Error ratio chart');
    expect(charts[0]).toHaveAttribute('viewBox', '0 0 396 180');
    fireEvent.click(screen.getByLabelText('p95'));
    expect(screen.getByRole('img', { name: /chart$/ })).toHaveAttribute('aria-label', 'p95 latency chart');
    // The endpoint list replaces the table and still selects.
    fireEvent.click(screen.getByTestId('row-GET /api/tasks'));
    expect(screen.getByTestId('row-GET /api/tasks')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Investigate (mock)' })).toBeInTheDocument();
  });

  it('compact: Show on chart switches the single chart to the finding metric and highlights it', async () => {
    const { engine: e } = engine();
    mocked.loadedBrowserModel.mockReturnValue({
      engine: e as never,
      model: browser.BROWSER_MODEL,
      loadMs: 1,
      fromCache: true,
      prefillChunk: { compiled: 1024, applied: 256 },
    });
    renderPanel(420, 600, { aiMode: 'browser' });
    fireEvent.click(screen.getByLabelText('Requests/s'));
    expect(screen.getByRole('img', { name: /chart$/ })).toHaveAttribute('aria-label', 'Requests/s chart');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Investigate (browser)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Investigate (browser)' }));
    await screen.findByTestId('investigation');
    fireEvent.click(screen.getByRole('button', { name: 'Show on chart' }));
    expect(screen.getByRole('img', { name: /chart$/ })).toHaveAttribute('aria-label', 'Error ratio chart');
    expect(screen.getByTestId('highlight-Error ratio')).toBeInTheDocument();
  });

  it('switches layout when Grafana resizes the panel, keeping the investigation result', async () => {
    const { resize } = renderPanel(900);
    fireEvent.click(screen.getByLabelText('Mock'));
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        answer,
        usage: { input_tokens: 1, output_tokens: 1 },
        estimated: true,
        provider: 'mock',
        model: 'mock',
        latencyMs: 1,
        fallbackRan: false,
      }),
    }) as unknown as typeof fetch;
    fireEvent.click(screen.getByRole('button', { name: 'Investigate (mock)' }));
    await screen.findByTestId('investigation');
    resize(420);
    expect(screen.getByTestId('layout-compact')).toBeInTheDocument();
    expect(screen.getByTestId('finding-accepted')).toBeInTheDocument();
    resize(900);
    expect(screen.getByTestId('layout-wide')).toBeInTheDocument();
    expect(screen.getByTestId('finding-accepted')).toBeInTheDocument();
  });
});
