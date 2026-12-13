/**
 * In-browser model provider (docs/EVIDENCE.md, "Browser provider").
 *
 * The model runs in this browser tab on WebGPU through WebLLM. Only the model files are downloaded
 * (from Hugging Face and the WebLLM model-library repository, then kept in the browser's cache);
 * the evidence, the prompt and the answer never leave the browser, and no API key exists.
 * The runtime is loaded on demand as a separate chunk, so the panel bundle stays small.
 */
import { ProxyCall, ProxyCallError } from './investigate';
import { ANSWER_JSON_SCHEMA, InstructionRequest, SYSTEM_PROMPT, userMessage } from './instructions';
import { ModelAnswer, ProxyResult } from './types';

/** One model and one set of inference settings for every arm and every call. */
export const BROWSER_MODEL = 'Qwen2.5-3B-Instruct-q4f16_1-MLC';
export const BROWSER_SETTINGS = {
  temperature: 0,
  top_p: 1,
  seed: 233,
  max_tokens: 1536,
  /** Tokens of prompt plus answer; the raw arm's first call is about 13k. */
  context_window_size: 16384,
  /**
   * Prompt tokens per GPU prefill step. The model library is compiled for 1,024; smaller steps keep each GPU
   * job short. With 1,024, raw-evidence prompts (about 13k tokens) crashed the window server of the 16 GB test Mac.
   */
  prefill_chunk_size: 256,
} as const;

/** The prompt must leave room for the answer inside the context window. */
export const BROWSER_PROMPT_LIMIT = BROWSER_SETTINGS.context_window_size - BROWSER_SETTINGS.max_tokens;

/**
 * Tokens per character for the size check, an upper estimate. The measured Qwen prompts used 0.37 (selected)
 * to 0.77 (raw, number-dense) tokens per character of system prompt plus user message.
 */
export const PROMPT_TOKENS_PER_CHAR = 0.8;

/** Estimated prompt tokens of one call (system prompt plus user message), before any GPU work. */
export function estimatePromptTokens(req: InstructionRequest): number {
  return Math.ceil((SYSTEM_PROMPT.length + userMessage(req).length) * PROMPT_TOKENS_PER_CHAR);
}

/** Why a request is too large for the browser model, or null when it fits. */
export function promptTooLarge(req: InstructionRequest): string | null {
  const est = estimatePromptTokens(req);
  return est > BROWSER_PROMPT_LIMIT
    ? `evidence too large for the browser model: about ${est.toLocaleString('en-US')} prompt tokens (estimated), limit ${BROWSER_PROMPT_LIMIT.toLocaleString('en-US')}. Choose selected or summary evidence, or a shorter time range.`
    : null;
}

/** WebLLM keeps the prefill step as a field of the loaded pipeline; lower it there (smaller steps are valid). */
export function applyPrefillChunk(
  engine: unknown,
  model: string,
  size: number
): { compiled: number | null; applied: number | null } {
  const pipelines = (engine as { loadedModelIdToPipeline?: Map<string, { prefillChunkSize?: number }> })
    ?.loadedModelIdToPipeline;
  const p = pipelines?.get?.(model);
  if (!p || typeof p.prefillChunkSize !== 'number') {
    return { compiled: null, applied: null };
  }
  const compiled = p.prefillChunkSize;
  if (size > 0 && size < compiled) {
    p.prefillChunkSize = size;
  }
  return { compiled, applied: p.prefillChunkSize };
}

export interface BrowserSupport {
  ok: boolean;
  /** Why the browser model cannot run here. */
  reason?: string;
  /** GPU adapter, e.g. "apple metal-3". */
  adapter?: string;
}

interface GpuLike {
  requestAdapter: () => Promise<{
    features: { has: (f: string) => boolean };
    info?: { vendor?: string; architecture?: string; description?: string };
  } | null>;
}

/** WebGPU with 16-bit float shaders is required by the q4f16 model build. */
export async function checkBrowserSupport(
  nav: { gpu?: GpuLike } | undefined = globalThis.navigator as never
): Promise<BrowserSupport> {
  if (!nav?.gpu) {
    return {
      ok: false,
      reason: 'WebGPU is not available in this browser. Use a recent Chrome or Edge on a device with a GPU.',
    };
  }
  let adapter: Awaited<ReturnType<GpuLike['requestAdapter']>>;
  try {
    adapter = await nav.gpu.requestAdapter();
  } catch (e) {
    return { ok: false, reason: `WebGPU adapter request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!adapter) {
    return { ok: false, reason: 'WebGPU is present, but this device offers no GPU adapter.' };
  }
  const name = [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') || 'unknown GPU';
  if (!adapter.features.has('shader-f16')) {
    return {
      ok: false,
      adapter: name,
      reason: `This GPU (${name}) lacks 16-bit float shaders (shader-f16), which ${BROWSER_MODEL} needs.`,
    };
  }
  return { ok: true, adapter: name };
}

/** The part of WebLLM's MLCEngine this provider uses. */
export interface BrowserEngine {
  resetChat: () => Promise<void>;
  chat: {
    completions: {
      create: (req: Record<string, unknown>) => Promise<{
        model?: string;
        choices: Array<{ message: { content: string | null }; finish_reason: string | null }>;
        usage?: {
          prompt_tokens: number;
          completion_tokens: number;
          extra?: {
            prefill_tokens_per_s?: number;
            decode_tokens_per_s?: number;
            time_to_first_token_s?: number;
            e2e_latency_s?: number;
          };
        };
      }>;
    };
  };
}

export interface LoadProgress {
  progress: number;
  text: string;
}

export interface LoadedModel {
  engine: BrowserEngine;
  model: string;
  /** Wall time from the start of loading until the engine was ready. */
  loadMs: number;
  /** The model files were already in the browser's cache before loading. */
  fromCache: boolean;
  /** Prefill step compiled into the model library, and the one in use (null if it could not be read). */
  prefillChunk: { compiled: number | null; applied: number | null };
}

let loading: Promise<LoadedModel> | null = null;
let loaded: LoadedModel | null = null;
let progressListener: ((p: LoadProgress) => void) | null = null;

/** Load the model once per page; later calls share it. A failed load can be retried. */
export function loadBrowserModel(
  onProgress?: (p: LoadProgress) => void,
  now: () => number = () => performance.now()
): Promise<LoadedModel> {
  progressListener = onProgress ?? null;
  if (!loading) {
    loading = (async () => {
      const t0 = now();
      const webllm = await import(/* webpackChunkName: "webllm" */ '@mlc-ai/web-llm');
      const fromCache = await webllm.hasModelInCache(BROWSER_MODEL).catch(() => false);
      const engine = await webllm.CreateMLCEngine(
        BROWSER_MODEL,
        { initProgressCallback: (r: LoadProgress) => progressListener?.({ progress: r.progress, text: r.text }) },
        { context_window_size: BROWSER_SETTINGS.context_window_size }
      );
      const prefillChunk = applyPrefillChunk(engine, BROWSER_MODEL, BROWSER_SETTINGS.prefill_chunk_size);
      loaded = {
        engine: engine as unknown as BrowserEngine,
        model: BROWSER_MODEL,
        loadMs: now() - t0,
        fromCache,
        prefillChunk,
      };
      return loaded;
    })().catch((e) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}

/** The model this page already loaded, if any. */
export function loadedBrowserModel(): LoadedModel | null {
  return loaded;
}

/** Test hook: forget a loaded engine. */
export function resetBrowserModel() {
  loading = null;
  loaded = null;
  progressListener = null;
}

/** Panels on one page share the engine, so calls run one after another: a second one must not reset a running chat. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job);
  queue = next.catch(() => undefined);
  return next;
}

/** One call to the in-browser model: a fresh chat, the shared instructions, grammar-constrained JSON output. */
export function browserCall(
  engine: BrowserEngine,
  model: string,
  now: () => number = () => performance.now()
): ProxyCall {
  return async (req) => {
    // Refuse before any GPU work: a prompt beyond the context window fails anyway, and long prefills strain small machines.
    const tooLarge = promptTooLarge(req);
    if (tooLarge) {
      throw new ProxyCallError(tooLarge, null, null, false);
    }
    let t0 = now();
    let res: Awaited<ReturnType<BrowserEngine['chat']['completions']['create']>>;
    try {
      res = await inTurn(async () => {
        await engine.resetChat();
        t0 = now(); // inference time only, without the wait for another panel's call
        return engine.chat.completions.create({
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userMessage(req) },
          ],
          temperature: BROWSER_SETTINGS.temperature,
          top_p: BROWSER_SETTINGS.top_p,
          seed: BROWSER_SETTINGS.seed,
          max_tokens: BROWSER_SETTINGS.max_tokens,
          response_format: { type: 'json_object', schema: ANSWER_JSON_SCHEMA },
        });
      });
    } catch (e) {
      throw new ProxyCallError(
        `browser model inference failed: ${e instanceof Error ? e.message : String(e)}`,
        null,
        null,
        true
      );
    }
    const latencyMs = now() - t0;
    const usage = res.usage
      ? { input_tokens: res.usage.prompt_tokens, output_tokens: res.usage.completion_tokens }
      : null;
    const choice = res.choices[0];
    let answer: ModelAnswer;
    try {
      answer = JSON.parse(choice?.message.content ?? '');
    } catch {
      const why =
        choice?.finish_reason === 'length'
          ? `the answer hit the ${BROWSER_SETTINGS.max_tokens}-token limit`
          : 'the answer is not valid JSON';
      throw new ProxyCallError(`browser model output unusable: ${why}`, null, usage, true);
    }
    if (!answer || !Array.isArray(answer.findings) || typeof answer.verdict !== 'string') {
      throw new ProxyCallError(
        'browser model output unusable: the answer does not match the schema',
        null,
        usage,
        true
      );
    }
    if (!usage) {
      throw new ProxyCallError('browser model reported no token usage', null, null, true);
    }
    const x = res.usage?.extra;
    const result: ProxyResult = {
      answer: { ...answer, follow_up: answer.follow_up ?? null },
      usage,
      estimated: false,
      provider: 'webllm',
      model: res.model || model,
      latencyMs,
      fallbackRan: false,
      stopReason: choice?.finish_reason ?? null,
      runtime: {
        prefillTokensPerS: x?.prefill_tokens_per_s,
        decodeTokensPerS: x?.decode_tokens_per_s,
        timeToFirstTokenS: x?.time_to_first_token_s,
        e2eLatencyS: x?.e2e_latency_s,
      },
    };
    return result;
  };
}
