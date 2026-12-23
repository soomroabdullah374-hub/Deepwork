// OpenAI-compatible chat completions for Groq or xAI, always at temperature 0.
// Tries strict JSON-schema output first; if the provider or model rejects a parameter,
// falls back step by step (and remembers what worked while the isolate is warm).

import { config } from '../env.ts';
import { fetchWithTimeout, HttpError } from '../http.ts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

type Mode = 'schema_strict_reasoning' | 'schema_strict' | 'json_object' | 'plain';
const MODES: Mode[] = ['schema_strict_reasoning', 'schema_strict', 'json_object', 'plain'];
let preferredMode: Mode | null = null;

export class LlmNotConfigured extends HttpError {
  constructor() {
    super(503, 'ai_not_configured', 'The assistant is not set up yet: add LLM_API_KEY to the Supabase Edge Function secrets.');
  }
}

export interface ChatOptions {
  /** Another model than the main one, for a small job. */
  model?: string;
  /** Less thinking for quick turns (a phone call); defaults to LLM_REASONING_EFFORT. */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /**
   * Someone is waiting: when the main model is rate limited, ask this model at once
   * (it has its own limit) instead of waiting for the limit to reset…
   */
  fallbackModel?: string;
  /** …unless the wait is no longer than this (the main model is the better one). */
  patienceMs?: number;
  /**
   * Cap on the answer, thinking included (default 4096). It counts against the minute's limit
   * whether it is used or not, so keep it small and give `moreTokens` for the rare long answer.
   */
  maxTokens?: number;
  /** An answer that was cut off is asked again, once, with this much room. */
  moreTokens?: number;
  /** Longest total wait for rate limits before giving up (someone on the phone can't wait long). */
  waitBudgetMs?: number;
}

/** What a request cost. `cached`: the part of the prompt the provider remembered, which doesn't count against its limits. */
export interface Tokens {
  prompt: number;
  cached: number;
  answer: number;
}

/** What is left of the provider's limits after a request: this minute's tokens and today's requests. */
const left = (h: Headers) =>
  `left ${h.get('x-ratelimit-remaining-tokens') ?? '?'}/${h.get('x-ratelimit-limit-tokens') ?? '?'} tokens a minute, ` +
  `${h.get('x-ratelimit-remaining-requests') ?? '?'}/${h.get('x-ratelimit-limit-requests') ?? '?'} requests a day`;

/** Which limit was hit, from the provider's words: "TPM limit 8000, used 4332, requested 5800". */
function whichLimit(text: string): string {
  const m = /\b(TPM|TPD|RPM|RPD)\b\)?:? *Limit (\d+), Used (\d+), Requested (\d+)/i.exec(text);
  return m ? `${m[1]} limit ${m[2]}, used ${m[3]}, requested ${m[4]}` : errorOf(text);
}

/** Less room than this and the model is cut off before it finishes. */
const MIN_ANSWER = 900;

function body(
  mode: Mode,
  model: string,
  messages: ChatMessage[],
  schema: Record<string, unknown>,
  name: string,
  opts: ChatOptions,
) {
  const llm = config.llm;
  // Reasoning tokens count toward the limit, so leave room for them.
  const base: Record<string, unknown> = {
    model,
    messages,
    temperature: 0,
    max_completion_tokens: opts.maxTokens ?? 4096,
  };
  if (mode === 'schema_strict_reasoning' || mode === 'schema_strict') {
    base.response_format = { type: 'json_schema', json_schema: { name, schema, strict: true } };
  }
  if (mode === 'schema_strict_reasoning') {
    base.reasoning_effort = opts.reasoningEffort ?? llm.reasoningEffort;
    base.include_reasoning = false;
  }
  if (mode === 'json_object') {
    base.response_format = { type: 'json_object' };
    base.messages = [
      ...messages,
      { role: 'system', content: `Return only a JSON object that matches this JSON schema:\n${JSON.stringify(schema)}` },
    ];
  }
  if (mode === 'plain') {
    base.messages = [
      ...messages,
      { role: 'system', content: `Reply with only a JSON object (no code fences) that matches:\n${JSON.stringify(schema)}` },
    ];
  }
  return base;
}

/** The provider's error code and message, short, for the logs (never the model's output). */
function errorOf(text: string): string {
  try {
    const e = (JSON.parse(text) as { error?: { code?: string; type?: string; message?: string } }).error ?? {};
    return `${e.code ?? e.type ?? ''} ${(e.message ?? '').slice(0, 160)}`.trim();
  } catch {
    return text.slice(0, 120);
  }
}

function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('no JSON in model output');
  }
}

/** Returns the parsed JSON object the model produced. */
export async function chatJson(
  messages: ChatMessage[],
  schema: Record<string, unknown>,
  name: string,
  opts: ChatOptions = {},
): Promise<{ data: unknown; model: string; mode: Mode; tokens?: Tokens }> {
  const llm = config.llm;
  if (!llm.apiKey) throw new LlmNotConfigured();
  const modes = preferredMode ? [preferredMode, ...MODES.filter((m) => m !== preferredMode)] : MODES;
  let model = opts.model ?? llm.model;
  let fallback = opts.fallbackModel && opts.fallbackModel !== llm.model ? opts.fallbackModel : null;
  let mainWait = 0; // what the main model asked us to wait, when we went to the fallback instead
  let fallbackFails = 0;
  let waited = 0;
  const pause = async (seconds: number) => {
    if (waited + seconds * 1000 > (opts.waitBudgetMs ?? Infinity)) {
      throw new HttpError(503, 'ai_busy', 'The assistant is busy right now. Please try again in a minute.');
    }
    waited += seconds * 1000;
    await new Promise((r) => setTimeout(r, seconds * 1000));
  };
  let lastError = '';
  let cap = opts.maxTokens ?? 4096;
  let more = opts.moreTokens ?? 0;
  let slips = 0;
  /** Cut off in the middle: once more, with more room. */
  const roomier = () => {
    if (more <= cap) return false;
    console.warn('llm answer cut off', model, `answer cap ${cap} -> ${more}`);
    cap = more;
    more = 0;
    return true;
  };
  for (const mode of modes) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetchWithTimeout(
        `${llm.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${llm.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body(mode, model, messages, schema, name, { ...opts, maxTokens: cap })),
        },
        60_000,
      );
      if (res.status === 429) {
        const wait = Math.min(Number(res.headers.get('retry-after') ?? '2') || 2, 20);
        console.warn('llm rate limited', model, `retry-after ${res.headers.get('retry-after') ?? '?'}s`, whichLimit(await res.text()), left(res.headers));
        if (fallback && model !== fallback && wait * 1000 > (opts.patienceMs ?? 0)) {
          // someone is waiting: the fallback model has its own limit, so ask it now
          mainWait = wait;
          model = fallback;
          continue;
        }
        // otherwise wait as told (capped) and try the same mode again
        await pause(wait);
        continue;
      }
      if (!res.ok) {
        const text = await res.text();
        const why = errorOf(text);
        lastError = `${res.status} ${why}`;
        // The prompt and the room for the answer count together against the minute's limit:
        // a long plan leaves less room.
        const over = res.status === 413 ? /Limit (\d+), Requested (\d+)/.exec(text) : null;
        if (over) {
          const smaller = cap - (Number(over[2]) - Number(over[1])) - 50;
          console.warn('llm request too large', model, over[0], `answer cap ${cap} -> ${smaller}`);
          if (smaller < MIN_ANSWER) throw new HttpError(503, 'ai_too_long', 'That was too much at once. Please ask for one thing at a time.');
          cap = smaller;
          more = 0;
          continue;
        }
        // It did not finish its JSON: usually cut off, sometimes a slip. Nothing wrong with the mode.
        if (res.status === 400 && /json_validate_failed|max completion tokens/i.test(text) && model !== fallback && (roomier() || !slips++)) {
          console.warn('llm answer was no JSON', model, why);
          continue;
        }
        if (model === fallback) {
          const missing = res.status === 404 || res.status === 403 || /model_not_found|model_decommissioned|does not exist/i.test(why);
          console.warn('llm fallback failed', model, res.status, why);
          if (missing || ++fallbackFails >= 2) {
            // not on this account, or failing again: wait for the main model after all
            fallback = null;
            model = llm.model;
            await pause(mainWait);
          }
          // otherwise (a one-off bad answer) ask the fallback once more
          continue;
        }
        if (res.status === 401 || res.status === 403) {
          throw new HttpError(503, 'ai_auth', 'The LLM key was rejected. Check LLM_API_KEY in the Supabase secrets.');
        }
        // a 400 means this mode's parameters aren't supported here: try the next mode
        if (res.status === 400) break;
        if (res.status >= 500 && attempt < 2) continue;
        break;
      }
      const out = await res.json();
      const content: string = out?.choices?.[0]?.message?.content ?? '';
      try {
        const data = extractJson(content);
        preferredMode = mode;
        const u = out?.usage;
        const tokens = u ? { prompt: u.prompt_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? 0, answer: u.completion_tokens ?? 0 } : undefined;
        if (tokens) console.log('llm', name, model, `prompt ${tokens.prompt} (${tokens.cached} remembered), answer ${tokens.answer}, ${left(res.headers)}`);
        return { data, model: out?.model ?? model, mode, tokens };
      } catch (err) {
        lastError = `unparseable output: ${(err as Error).message}`;
        if (out?.choices?.[0]?.finish_reason === 'length' && roomier()) continue;
        break;
      }
    }
  }
  console.error('llm failed', lastError);
  throw new HttpError(502, 'ai_failed', 'The assistant could not answer just now. Please try again.');
}
