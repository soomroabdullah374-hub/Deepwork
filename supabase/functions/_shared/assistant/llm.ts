// OpenAI-compatible chat completions for Groq or xAI, always at temperature 0.
// Tries strict JSON-schema output first; if the provider or model rejects a parameter,
// falls back step by step (and remembers what worked while the isolate is warm).
// Every model has limits of its own: when one is out of room, another one answers.

import { config } from '../env.ts';
import { fetchWithTimeout, HttpError } from '../http.ts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

type Mode = 'schema_strict_reasoning' | 'schema_strict' | 'json_object_quiet' | 'json_object' | 'plain';
const STRICT: Mode[] = ['schema_strict_reasoning', 'schema_strict', 'json_object', 'plain'];
// "quiet": it doesn't think first, which would eat the room for the answer
const LOOSE: Mode[] = ['json_object_quiet', 'json_object', 'plain'];
const worked = new Map<string, Mode>();

/** How to ask a model, the best way first. On Groq only OpenAI's models can be held to a schema. */
function waysFor(model: string): Mode[] {
  const ways = config.llm.provider === 'groq' && !model.startsWith('openai/') ? LOOSE : STRICT;
  const known = worked.get(model);
  return known ? [known, ...ways.filter((w) => w !== known)] : ways;
}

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
   * Someone is waiting: when the main model has no room, ask one of these at once (each has
   * limits of its own, the best comes first) instead of waiting for the limit to reset…
   */
  standIns?: string[];
  /** …unless the wait is no longer than this (the better one is worth a moment). */
  patienceMs?: number;
  /**
   * Cap on the answer, thinking included (default 4096). It counts against the minute's limit
   * whether it is used or not, so keep it small and give `moreTokens` for the rare long answer.
   */
  maxTokens?: number;
  /** An answer that was cut off is asked again, once, with this much room. */
  moreTokens?: number;
  /** Longest total wait for rate limits before giving up (default a minute; someone on the phone can't wait long). */
  waitBudgetMs?: number;
}

/** For a small job: the smallest model and what stands in for it. The main one's few requests are for what people say. */
export function smallJob(opts: ChatOptions = {}): ChatOptions {
  const [model, ...standIns] = config.llm.standIns.toReversed();
  return { model, standIns, reasoningEffort: 'low', ...opts };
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
/** Whatever happens, it ends. */
const MOST_REQUESTS = 12;

/** Nobody has room: when it makes sense to ask again. */
function busyFor(ms: number): HttpError {
  const minutes = Math.ceil(ms / 60_000);
  const text = minutes <= 1
    ? 'The assistant is busy right now. Please try again in a minute.'
    : `The assistant has reached its limit for now. Try again in about ${minutes < 90 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`}, or add it yourself from Today.`;
  return new HttpError(503, 'ai_busy', text, { retry_in: Math.ceil(ms / 1000) });
}

/** For a model that can't be held to a shape. It goes with the instructions: some models take a system message only at the start. */
const inWords = (messages: ChatMessage[], shape: string): ChatMessage[] =>
  messages[0]?.role === 'system'
    ? [{ role: 'system', content: `${messages[0].content}\n\n${shape}` }, ...messages.slice(1)]
    : [{ role: 'system', content: shape }, ...messages];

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
  if (mode === 'json_object' || mode === 'json_object_quiet') base.response_format = { type: 'json_object' };
  if (mode === 'json_object_quiet') base.reasoning_effort = 'none';
  if (!mode.startsWith('schema')) {
    base.messages = inWords(messages, `Return only a JSON object, without anything around it, that matches this JSON schema:\n${JSON.stringify(schema)}`);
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
  const main = opts.model ?? llm.model;
  // who can still answer, the best first
  let able = [...new Set([main, ...(opts.standIns ?? [])])].map((model) => ({ model, ways: waysFor(model), slips: 0, freeAt: 0 }));
  type Able = (typeof able)[number];
  const drop = (who: Able) => (able = able.filter((a) => a !== who));
  const anotherWay = (who: Able) => {
    who.ways = who.ways.slice(1);
    if (!who.ways.length) drop(who);
  };

  const budget = opts.waitBudgetMs ?? 60_000;
  let waited = 0;
  /** The best one that has room now or in a moment, else the one that has it first. */
  const next = async (): Promise<Able> => {
    const now = Date.now();
    const rest = (a: Able) => Math.max(0, a.freeAt - now);
    const soonest = Math.min(...able.map(rest));
    const who = able.find((a) => rest(a) <= Math.max(soonest, Math.min(opts.patienceMs ?? 0, budget - waited)))!;
    const pause = rest(who);
    if (waited + pause > budget) throw busyFor(pause);
    waited += pause;
    if (pause) await new Promise((r) => setTimeout(r, pause));
    return who;
  };

  let lastError = '';
  let cap = opts.maxTokens ?? 4096;
  let more = opts.moreTokens ?? 0;
  /** Cut off in the middle: once more, with more room. */
  const roomier = (model: string) => {
    if (more <= cap) return false;
    console.warn('llm answer cut off', model, `answer cap ${cap} -> ${more}`);
    cap = more;
    more = 0;
    return true;
  };

  for (let asked = 0; able.length && asked < MOST_REQUESTS; asked++) {
    const who = await next();
    const { model, ways: [mode] } = who;
    let res: Response;
    try {
      res = await fetchWithTimeout(
        `${llm.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${llm.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body(mode, model, messages, schema, name, { ...opts, maxTokens: cap })),
        },
        able.length > 1 ? 15_000 : 60_000,
      );
    } catch (err) {
      console.warn('llm no answer', model, (err as Error).message);
      drop(who);
      if (!able.length) throw err;
      continue;
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after')) || 2;
      console.warn('llm rate limited', model, `retry-after ${res.headers.get('retry-after') ?? '?'}s`, whichLimit(await res.text()), left(res.headers));
      who.freeAt = Date.now() + wait * 1000;
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      const why = errorOf(text);
      lastError = `${model} ${res.status} ${why}`;
      // The prompt and the room for the answer count together against the minute's limit:
      // a long plan leaves less room.
      const over = res.status === 413 ? /Limit (\d+), Requested (\d+)/.exec(text) : null;
      if (over) {
        const smaller = cap - (Number(over[2]) - Number(over[1])) - 50;
        console.warn('llm request too large', model, over[0], `answer cap ${cap} -> ${smaller}`);
        if (smaller >= MIN_ANSWER) {
          cap = smaller;
          more = 0;
        } else {
          drop(who);
          if (!able.length) throw new HttpError(503, 'ai_too_long', 'That was too much at once. Please ask for one thing at a time.');
        }
        continue;
      }
      if (res.status === 404 || (res.status === 403 && model !== main) || /model_not_found|model_decommissioned|does not exist/i.test(why)) {
        console.warn('llm model not there', lastError);
        drop(who);
      } else if (res.status === 401 || res.status === 403) {
        throw new HttpError(503, 'ai_auth', 'The LLM key was rejected. Check LLM_API_KEY in the Supabase secrets.');
      } else if (res.status === 400 && !/json_validate_failed|max completion tokens/i.test(text)) {
        anotherWay(who); // this mode's parameters aren't supported here
      } else {
        // It did not finish its JSON (usually cut off, sometimes a slip), or it is down: once more
        console.warn('llm answer failed', lastError);
        if (!(res.status === 400 && roomier(model)) && who.slips++) drop(who);
      }
      continue;
    }
    const out = await res.json();
    const choice = out?.choices?.[0];
    try {
      const data = extractJson(choice?.message?.content ?? '');
      worked.set(model, mode);
      const u = out?.usage;
      const tokens = u ? { prompt: u.prompt_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? 0, answer: u.completion_tokens ?? 0 } : undefined;
      if (tokens) console.log('llm', name, model, mode, `prompt ${tokens.prompt} (${tokens.cached} remembered), answer ${tokens.answer}, ${left(res.headers)}`);
      return { data, model: out?.model ?? model, mode, tokens };
    } catch (err) {
      lastError = `${model} unparseable output: ${(err as Error).message}`;
      if (!(choice?.finish_reason === 'length' && roomier(model))) anotherWay(who);
    }
  }
  console.error('llm failed', lastError);
  throw new HttpError(502, 'ai_failed', 'The assistant could not answer just now. Please try again.');
}
