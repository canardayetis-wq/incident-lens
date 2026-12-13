import {
  BROWSER_MODEL,
  BROWSER_SETTINGS,
  BROWSER_PROMPT_LIMIT,
  BrowserEngine,
  applyPrefillChunk,
  estimatePromptTokens,
  promptTooLarge,
  browserCall,
  checkBrowserSupport,
  loadBrowserModel,
  loadedBrowserModel,
  resetBrowserModel,
} from './browser';
import { ANSWER_JSON_SCHEMA, SYSTEM_PROMPT, userMessage } from './instructions';
import { ProxyCallError } from './investigate';
import { ModelAnswer } from './types';

jest.mock('@mlc-ai/web-llm', () => ({
  hasModelInCache: jest.fn(async () => true),
  CreateMLCEngine: jest.fn(async (_id: string, cfg: { initProgressCallback?: (r: unknown) => void }) => {
    cfg.initProgressCallback?.({ progress: 0.5, text: 'Fetching param cache[1/2]', timeElapsed: 1 });
    cfg.initProgressCallback?.({ progress: 1, text: 'Finish loading', timeElapsed: 2 });
    return { tag: 'engine' };
  }),
}));
const webllm = require('@mlc-ai/web-llm') as { CreateMLCEngine: jest.Mock; hasModelInCache: jest.Mock };

const answer: ModelAnswer = {
  verdict: 'incident',
  findings: [
    {
      endpoint: 'POST /api/tasks',
      metric: 'errorRatio',
      from: '2026-12-05T22:38:15Z',
      to: '2026-12-05T22:40:45Z',
      claim: 'Interval error ratio 0.723.',
      evidence_ids: ['E11'],
    },
  ],
  follow_up: null,
};

function engine(
  content: string | null,
  finish = 'stop',
  usage: unknown = {
    prompt_tokens: 1855,
    completion_tokens: 155,
    extra: { prefill_tokens_per_s: 233, decode_tokens_per_s: 14, time_to_first_token_s: 7.9, e2e_latency_s: 18.8 },
  }
) {
  const create = jest.fn(async () => ({
    model: BROWSER_MODEL,
    choices: [{ message: { content }, finish_reason: finish }],
    usage,
  }));
  const resetChat = jest.fn(async () => undefined);
  return { e: { resetChat, chat: { completions: { create } } } as unknown as BrowserEngine, create, resetChat };
}

let clock = 0;
const now = () => (clock += 1000);

describe('browser provider: support check', () => {
  const adapter = (f16: boolean) => ({
    features: { has: (f: string) => f16 && f === 'shader-f16' },
    info: { vendor: 'apple', architecture: 'metal-3' },
  });

  it('reports a browser without WebGPU', async () => {
    const s = await checkBrowserSupport({});
    expect(s.ok).toBe(false);
    expect(s.reason).toMatch(/WebGPU is not available/);
  });

  it('reports WebGPU without an adapter', async () => {
    const s = await checkBrowserSupport({ gpu: { requestAdapter: async () => null } });
    expect(s).toEqual({ ok: false, reason: expect.stringMatching(/no GPU adapter/) });
  });

  it('reports a failed adapter request', async () => {
    const s = await checkBrowserSupport({ gpu: { requestAdapter: async () => Promise.reject(new Error('blocked')) } });
    expect(s.reason).toMatch(/adapter request failed: blocked/);
  });

  it('reports a GPU without 16-bit float shaders, naming it', async () => {
    const s = await checkBrowserSupport({ gpu: { requestAdapter: async () => adapter(false) } });
    expect(s.ok).toBe(false);
    expect(s.adapter).toBe('apple metal-3');
    expect(s.reason).toMatch(/shader-f16/);
  });

  it('accepts a GPU with shader-f16', async () => {
    expect(await checkBrowserSupport({ gpu: { requestAdapter: async () => adapter(true) } })).toEqual({
      ok: true,
      adapter: 'apple metal-3',
    });
  });
});

describe('browser provider: one call', () => {
  it('sends the shared instructions and schema with fixed settings, after a fresh chat', async () => {
    const { e, create, resetChat } = engine(JSON.stringify(answer));
    await browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'selected', evidence: 'E1 x' });
    expect(resetChat).toHaveBeenCalledTimes(1);
    const req = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(req.messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: 'Evidence:\nE1 x' },
    ]);
    expect(req.response_format).toEqual({ type: 'json_object', schema: ANSWER_JSON_SCHEMA });
    expect(req).toMatchObject({ temperature: 0, top_p: 1, seed: 233, max_tokens: BROWSER_SETTINGS.max_tokens });
  });

  it('a follow-up sends evidence, first answer and new items in one user turn', async () => {
    const { e, create } = engine(JSON.stringify(answer));
    const req = {
      mode: 'browser' as const,
      arm: 'summary' as const,
      evidence: 'E1 x',
      previousAnswer: answer,
      followUpEvidence: 'Follow-up samples:\nE2 y',
    };
    await browserCall(e, BROWSER_MODEL, now)(req);
    const msgs = ((create.mock.calls[0] as unknown[])[0] as { messages: Array<{ content: string }> }).messages;
    expect(msgs[1].content).toBe(userMessage(req));
    expect(msgs[1].content).toMatch(/Your first answer:\n\{"verdict":"incident"/);
    expect(msgs[1].content.endsWith('Give your final answer.')).toBe(true);
  });

  it('returns runtime token counts (not estimates), the model, latency and speeds', async () => {
    clock = 0;
    const { e } = engine(JSON.stringify({ ...answer, follow_up: undefined }));
    const r = await browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'selected', evidence: 'E1' });
    expect(r.usage).toEqual({ input_tokens: 1855, output_tokens: 155 });
    expect(r.estimated).toBe(false);
    expect(r.provider).toBe('webllm');
    expect(r.model).toBe(BROWSER_MODEL);
    expect(r.latencyMs).toBe(1000);
    expect(r.answer.follow_up).toBeNull();
    expect(r.runtime).toEqual({
      prefillTokensPerS: 233,
      decodeTokensPerS: 14,
      timeToFirstTokenS: 7.9,
      e2eLatencyS: 18.8,
    });
  });

  it('a truncated answer fails with the known usage and says why', async () => {
    const { e } = engine('{"verdict":"incid', 'length');
    const p = browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'raw', evidence: 'E1' });
    await expect(p).rejects.toThrow(/1536-token limit/);
    await p.catch((err: ProxyCallError) => {
      expect(err.usage).toEqual({ input_tokens: 1855, output_tokens: 155 });
      expect(err.providerCalled).toBe(true);
    });
  });

  it('rejects JSON that is not an answer', async () => {
    const { e } = engine('{"foo":1}');
    await expect(browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'raw', evidence: 'E1' })).rejects.toThrow(
      /does not match the schema/
    );
  });

  it('reports a runtime error as a failed inference', async () => {
    const { e, create } = engine('');
    create.mockRejectedValueOnce(new Error('Device lost'));
    await expect(browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'raw', evidence: 'E1' })).rejects.toThrow(
      'browser model inference failed: Device lost'
    );
  });

  it('refuses an answer without runtime usage rather than estimating', async () => {
    const { e } = engine(JSON.stringify(answer), 'stop', null);
    await expect(browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'raw', evidence: 'E1' })).rejects.toThrow(
      /no token usage/
    );
  });

  it('makes no network request', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const { e } = engine(JSON.stringify(answer));
    await browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'selected', evidence: 'E1' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// Self-review 1.3 (engineer finding 2): the panel had no size limit, so raw evidence over a long range could
// start a prompt beyond the context window on the user's GPU.
describe('regression 1.3.2: browser provider prompt-size limit', () => {
  // Measured in the browser evaluation: the 6-minute raw evidence (14,145 characters) was 12,966 prompt tokens.
  const sixMinuteRaw = 'x'.repeat(14145);

  it('the limit is the context window minus the reserved answer', () => {
    expect(BROWSER_PROMPT_LIMIT).toBe(BROWSER_SETTINGS.context_window_size - BROWSER_SETTINGS.max_tokens);
  });

  it('estimates above the measured count for the 6-minute raw evidence, and still accepts it', () => {
    expect(estimatePromptTokens({ evidence: sixMinuteRaw })).toBeGreaterThan(12966);
    expect(promptTooLarge({ evidence: sixMinuteRaw })).toBeNull();
  });

  it('refuses evidence beyond the limit and says what to do', () => {
    const msg = promptTooLarge({ evidence: 'x'.repeat(20000) });
    expect(msg).toMatch(/^evidence too large for the browser model: about [\d,]+ prompt tokens \(estimated\), limit 14,848\./);
    expect(msg).toMatch(/selected or summary evidence, or a shorter time range/);
  });

  it('counts a follow-up turn (first answer and new items) too', () => {
    const base = { evidence: 'x'.repeat(14000) };
    expect(promptTooLarge(base)).toBeNull();
    expect(promptTooLarge({ ...base, previousAnswer: answer, followUpEvidence: 'y'.repeat(4000) })).not.toBeNull();
  });

  it('browserCall refuses before any GPU work and marks the provider as not called', async () => {
    const { e, create, resetChat } = engine(JSON.stringify(answer));
    await expect(
      browserCall(e, BROWSER_MODEL, now)({ mode: 'browser', arm: 'raw', evidence: 'x'.repeat(20000) })
    ).rejects.toMatchObject({ name: 'ProxyCallError', usage: null, providerCalled: false });
    expect(resetChat).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('browser provider: two panels on one page', () => {
  it('runs calls one after another, so a second call never resets a running chat', async () => {
    const log: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { e, create, resetChat } = engine(JSON.stringify(answer));
    const reply = create.getMockImplementation()!;
    resetChat.mockImplementation(async () => void log.push('reset'));
    create.mockImplementation(async () => {
      log.push('start');
      await gate;
      log.push('end');
      return reply();
    });
    const call = browserCall(e, BROWSER_MODEL, now);
    const req = { mode: 'browser' as const, arm: 'selected' as const, evidence: 'E1 x' };
    const both = Promise.all([call(req), call(req)]);
    await new Promise((r) => setTimeout(r, 0));
    expect(log).toEqual(['reset', 'start']);
    release();
    await both;
    expect(log).toEqual(['reset', 'start', 'end', 'reset', 'start', 'end']);
  });

  it('a failed call does not block the next one', async () => {
    const { e, create } = engine(JSON.stringify(answer));
    create.mockImplementationOnce(async () => Promise.reject(new Error('device lost')));
    const call = browserCall(e, BROWSER_MODEL, now);
    const req = { mode: 'browser' as const, arm: 'selected' as const, evidence: 'E1 x' };
    await expect(call(req)).rejects.toThrow(/device lost/);
    await expect(call(req)).resolves.toMatchObject({ provider: 'webllm' });
  });
});

describe('browser provider: prefill step', () => {
  const eng = (size?: number) => ({ loadedModelIdToPipeline: new Map([[BROWSER_MODEL, { prefillChunkSize: size }]]) });

  it('lowers the compiled prefill step to the fixed setting', () => {
    const e = eng(1024);
    expect(applyPrefillChunk(e, BROWSER_MODEL, 256)).toEqual({ compiled: 1024, applied: 256 });
    expect(e.loadedModelIdToPipeline.get(BROWSER_MODEL)?.prefillChunkSize).toBe(256);
  });

  it('never raises it above the compiled size', () => {
    expect(applyPrefillChunk(eng(128), BROWSER_MODEL, 256)).toEqual({ compiled: 128, applied: 128 });
  });

  it('reports when the runtime does not expose it', () => {
    expect(applyPrefillChunk({}, BROWSER_MODEL, 256)).toEqual({ compiled: null, applied: null });
    expect(applyPrefillChunk(eng(undefined), BROWSER_MODEL, 256)).toEqual({ compiled: null, applied: null });
  });
});

describe('browser provider: loading', () => {
  beforeEach(() => {
    resetBrowserModel();
    webllm.CreateMLCEngine.mockClear();
  });

  it('loads once per page with the fixed context window, reports progress and the load time', async () => {
    clock = 0;
    const progress: number[] = [];
    const l = await loadBrowserModel((p) => progress.push(p.progress), now);
    expect(l).toMatchObject({ model: BROWSER_MODEL, loadMs: 1000, fromCache: true });
    expect(progress).toEqual([0.5, 1]);
    expect(webllm.CreateMLCEngine).toHaveBeenCalledWith(BROWSER_MODEL, expect.any(Object), {
      context_window_size: BROWSER_SETTINGS.context_window_size,
    });
    expect(loadedBrowserModel()).toBe(l);
    await loadBrowserModel(undefined, now);
    expect(webllm.CreateMLCEngine).toHaveBeenCalledTimes(1);
  });

  it('a failed load can be retried', async () => {
    webllm.CreateMLCEngine.mockRejectedValueOnce(new Error('Out of memory'));
    await expect(loadBrowserModel(undefined, now)).rejects.toThrow('Out of memory');
    expect(loadedBrowserModel()).toBeNull();
    await expect(loadBrowserModel(undefined, now)).resolves.toMatchObject({ model: BROWSER_MODEL });
    expect(webllm.CreateMLCEngine).toHaveBeenCalledTimes(2);
  });
});
