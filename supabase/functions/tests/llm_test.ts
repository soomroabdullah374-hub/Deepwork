import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { config } from '../_shared/env.ts';
import { chatJson, smallJob } from '../_shared/assistant/llm.ts';

const MAIN = 'openai/gpt-oss-120b';
const SMALL = 'openai/gpt-oss-20b';
const THIRD = 'qwen/qwen3.8-27b';

interface FakeOptions {
  missing?: Set<string>;
  once?: boolean;
  /** One for all, or one for each model. */
  retryAfter?: string | Record<string, string>;
  badOnce?: Set<string>;
  down?: Set<string>;
  /** Answers 400 to a request with one of these in it. */
  refuses?: string[];
  prompt?: number;
  /** Tokens a minute, for all of them or by model. */
  perMinute?: number;
  small?: Record<string, number>;
  needs?: number;
}

// Stands in for the provider: rate-limited models answer 429 (once each, when `once`),
// missing ones 404, broken ones 503, the rest answer.
function fakeProvider(limited: Set<string>, opts: FakeOptions = {}) {
  const models: string[] = [];
  const caps: number[] = [];
  // deno-lint-ignore no-explicit-any
  const bodies: any[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    models.push(body.model);
    bodies.push(body);
    caps.push(body.max_completion_tokens ?? body.max_tokens);
    if (opts.down?.has(body.model)) return Promise.resolve(new Response('{"error":{"message":"over capacity"}}', { status: 503 }));
    const refused = opts.refuses?.find((name) => name in body);
    if (refused) return Promise.resolve(new Response(`{"error":{"message":"${refused} is not supported"}}`, { status: 400 }));
    const asked = (opts.prompt ?? 0) + caps.at(-1)!;
    const room = opts.small?.[body.model] ?? opts.perMinute;
    if (room && asked > room) {
      const message = `Request too large for model \`${body.model}\` in organization \`org_x\` service tier \`on_demand\` on tokens per minute (TPM): Limit ${room}, Requested ${asked}, please reduce your message size and try again.`;
      return Promise.resolve(Response.json({ error: { message, type: 'tokens', code: 'rate_limit_exceeded' } }, { status: 413 }));
    }
    if (opts.needs && caps.at(-1)! < opts.needs) {
      const error = { message: "Failed to generate JSON. Please adjust your prompt. See 'failed_generation' for more details.", code: 'json_validate_failed', failed_generation: 'max completion tokens reached before generating a valid document' };
      return Promise.resolve(Response.json({ error }, { status: 400 }));
    }
    if (opts.badOnce?.has(body.model)) {
      opts.badOnce.delete(body.model);
      return Promise.resolve(new Response('{"error":{"code":"json_validate_failed","message":"Failed to generate JSON"}}', { status: 400 }));
    }
    if (opts.missing?.has(body.model)) {
      return Promise.resolve(new Response('{"error":{"message":"model not found"}}', { status: 404 }));
    }
    if (limited.has(body.model)) {
      if (opts.once) limited.delete(body.model);
      return Promise.resolve(
        new Response('{"error":{"message":"rate limited"}}', {
          status: 429,
          headers: { 'retry-after': (typeof opts.retryAfter === 'object' ? opts.retryAfter[body.model] : opts.retryAfter) ?? '9' },
        }),
      );
    }
    return Promise.resolve(Response.json({ model: body.model, choices: [{ message: { content: '{"ok":true}' } }] }));
  }) as typeof fetch;
  return { models, caps, bodies, restore: () => (globalThis.fetch = real) };
}

Deno.test('on a call, a rate-limited model hands over to the fallback at once', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(['openai/gpt-oss-120b']));
  try {
    const t0 = Date.now();
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', {
      standIns: [SMALL],
      maxTokens: 1500,
    });
    assertEquals(out.data, { ok: true });
    assertEquals(out.model, 'openai/gpt-oss-20b');
    assertEquals(provider.models, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
    assert(Date.now() - t0 < 2000, 'no waiting for the limit to reset');
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('it tells what a request cost, and how much of it the provider remembered', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const real = globalThis.fetch;
  const usage = { prompt_tokens: 3800, completion_tokens: 420, prompt_tokens_details: { cached_tokens: 3328 } };
  globalThis.fetch = (() => Promise.resolve(Response.json({ choices: [{ message: { content: '{"ok":true}' } }], usage }))) as typeof fetch;
  try {
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test');
    assertEquals(out.tokens, { prompt: 3800, cached: 3328, answer: 420 });
  } finally {
    globalThis.fetch = real;
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('the fallback is not used when the main model answers', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set());
  try {
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { standIns: [SMALL] });
    assertEquals(out.model, 'openai/gpt-oss-120b');
    assertEquals(provider.models, ['openai/gpt-oss-120b']);
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('a fallback that is not on the account means waiting for the main model after all', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(['openai/gpt-oss-120b']), {
    missing: new Set(['openai/gpt-oss-20b']),
    once: true,
    retryAfter: '1',
  });
  try {
    const t0 = Date.now();
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { standIns: [SMALL] });
    assertEquals(out.data, { ok: true });
    assertEquals(provider.models, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
    assert(Date.now() - t0 >= 1000, 'waited as the main model asked');
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('one bad answer from the fallback is asked again, without waiting', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(['openai/gpt-oss-120b']), { badOnce: new Set(['openai/gpt-oss-20b']) });
  try {
    const t0 = Date.now();
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { standIns: [SMALL] });
    assertEquals(out.model, 'openai/gpt-oss-20b');
    assertEquals(provider.models, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'openai/gpt-oss-20b']);
    assert(Date.now() - t0 < 2000, 'no waiting');
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('a call never waits past its budget: it says the assistant is busy', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(['openai/gpt-oss-120b']));
  try {
    const t0 = Date.now();
    const err = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { waitBudgetMs: 5_000 })
      .then(() => null, (e) => e);
    assertEquals(err?.code, 'ai_busy');
    assertEquals(provider.models, ['openai/gpt-oss-120b']); // retry-after 9 s is past the 5 s budget
    assert(Date.now() - t0 < 2000, 'gave up at once');
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('a long plan leaves less room for the answer, and is asked again at once', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(), { prompt: 6000, perMinute: 8000 });
  try {
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { maxTokens: 3500 });
    assertEquals(out.data, { ok: true });
    assertEquals(provider.caps, [3500, 1950]);
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('with no room left for an answer it says what to do, instead of trying three times', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(), { prompt: 7500, perMinute: 8000 });
  try {
    const err = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { maxTokens: 3500 }).then(() => null, (e) => e);
    assertEquals([err?.code, err?.status], ['ai_too_long', 503]);
    assertEquals(provider.caps.length, 1);
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('an answer that was cut off is asked again with more room, once', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(), { needs: 2500 });
  try {
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { maxTokens: 2000, moreTokens: 3500 });
    assertEquals([out.data, out.mode], [{ ok: true }, 'schema_strict_reasoning']);
    assertEquals(provider.caps, [2000, 3500]);
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('a slip in the JSON is asked again in the same way', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(), { badOnce: new Set(['openai/gpt-oss-120b']) });
  try {
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { maxTokens: 2000 });
    assertEquals([out.data, out.mode, provider.models.length], [{ ok: true }, 'schema_strict_reasoning', 2]);
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

Deno.test('the assistant waits a moment for the better model, but not long', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const opts = { standIns: [SMALL], patienceMs: 4000, waitBudgetMs: 12_000 };
  const soon = fakeProvider(new Set(['openai/gpt-oss-120b']), { once: true, retryAfter: '1' });
  try {
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', opts);
    assertEquals([out.model, soon.models], ['openai/gpt-oss-120b', ['openai/gpt-oss-120b', 'openai/gpt-oss-120b']]);
  } finally {
    soon.restore();
  }
  const later = fakeProvider(new Set(['openai/gpt-oss-120b']), { retryAfter: '15' });
  try {
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', opts);
    assertEquals([out.model, later.models], ['openai/gpt-oss-20b', ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']]);
  } finally {
    later.restore();
    Deno.env.delete('LLM_API_KEY');
  }
});

/** One request with the fake provider in place. */
async function asked(limited: string[], opts: FakeOptions, chat: Parameters<typeof chatJson>[3]) {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(limited), opts);
  const t0 = Date.now();
  try {
    const messages = [{ role: 'system' as const, content: 'Be brief.' }, { role: 'user' as const, content: 'hi' }];
    const out = await chatJson(messages, { type: 'object', title: 'the shape' }, 'test', chat).then((o) => o, (err) => err);
    return { model: out.model, mode: out.mode, code: out.code, message: out.message as string, models: provider.models, bodies: provider.bodies, ms: Date.now() - t0 };
  } finally {
    provider.restore();
    Deno.env.delete('LLM_API_KEY');
  }
}

Deno.test('with no room in the first stand-in either, the next one is asked, without waiting', async () => {
  const out = await asked([MAIN, SMALL], {}, { standIns: [SMALL, THIRD] });
  assertEquals([out.model, out.models], [THIRD, [MAIN, SMALL, THIRD]]);
  assert(out.ms < 1000);
  // one that is not on the account is left out
  const missing = await asked([MAIN], { missing: new Set([SMALL]) }, { standIns: [SMALL, THIRD] });
  assertEquals([missing.model, missing.models], [THIRD, [MAIN, SMALL, THIRD]]);
});

Deno.test('a model without strict JSON gets the shape in words, as part of the instructions, and does not think aloud', async () => {
  const out = await asked([MAIN], {}, { standIns: [THIRD], maxTokens: 700 });
  const [main, third] = out.bodies;
  assertEquals([main.response_format.type, main.include_reasoning], ['json_schema', false]);
  assertEquals([third.response_format.type, third.reasoning_effort, 'include_reasoning' in third], ['json_object', 'none', false]);
  assertEquals(third.messages.map((m: { role: string }) => m.role), ['system', 'user']);
  assertStringIncludes(third.messages[0].content, 'Be brief.');
  assertStringIncludes(third.messages[0].content, '"title":"the shape"');
  assertStringIncludes(third.messages[0].content, 'JSON');
});

Deno.test('a model that can not be asked like that is asked another way, and each keeps to what worked for it', async () => {
  const OTHER = 'some/other-model';
  const picky = await asked([MAIN], { refuses: ['reasoning_effort'] }, { standIns: [OTHER] });
  assertEquals([picky.model, picky.mode, picky.models], [OTHER, 'json_object', [MAIN, MAIN, OTHER, OTHER]]);
  const again = await asked([MAIN], {}, { standIns: [OTHER] });
  assertEquals([again.mode, again.models], ['json_object', [MAIN, OTHER]]);
  const main = await asked([], {}, { standIns: [OTHER] });
  assertEquals([main.model, main.mode], [MAIN, 'schema_strict_reasoning']);
});

Deno.test('all of them out of room: it waits for the one that is free first', async () => {
  const out = await asked([MAIN, SMALL, THIRD], { once: true, retryAfter: { [MAIN]: '9', [SMALL]: '1', [THIRD]: '9' } }, { standIns: [SMALL, THIRD], waitBudgetMs: 5000 });
  assertEquals([out.model, out.models], [SMALL, [MAIN, SMALL, THIRD, SMALL]]);
  assert(out.ms >= 1000 && out.ms < 3000);
});

Deno.test('out of requests for longer, it says for how long instead of "a minute"', async () => {
  const day = { retryAfter: { [MAIN]: '5000', [SMALL]: '830', [THIRD]: '3000' } };
  const out = await asked([MAIN, SMALL, THIRD], day, { standIns: [SMALL, THIRD], waitBudgetMs: 60_000 });
  assertEquals([out.code, out.models], ['ai_busy', [MAIN, SMALL, THIRD]]);
  assertStringIncludes(out.message, 'in about 14 minutes');
  assertStringIncludes((await asked([MAIN], { retryAfter: '9000' }, { waitBudgetMs: 60_000 })).message, 'in about 3 hours');
  assertStringIncludes((await asked([MAIN], { retryAfter: '40' }, { waitBudgetMs: 5000 })).message, 'in a minute');
  // nobody waits for ever when nothing was said about it
  assertEquals((await asked([MAIN], { retryAfter: '300' }, {})).code, 'ai_busy');
});

Deno.test('a stand-in with too little room for this makes way for the next one', async () => {
  const out = await asked([MAIN], { small: { [SMALL]: 4000 }, prompt: 5000 }, { standIns: [SMALL, THIRD], maxTokens: 2000 });
  assertEquals([out.model, out.models], [THIRD, [MAIN, SMALL, THIRD]]);
  assertEquals(out.bodies.map((b) => b.max_completion_tokens), [2000, 2000, 2000]);
  // nobody has room for it: that is what it says
  const none = await asked([], { small: { [MAIN]: 5000, [SMALL]: 5000 }, prompt: 5000 }, { standIns: [SMALL], maxTokens: 2000 });
  assertEquals([none.code, none.models], ['ai_too_long', [MAIN, SMALL]]);
});

Deno.test('a model that is down hands over to the next one', async () => {
  const out = await asked([], { down: new Set([MAIN]) }, { standIns: [SMALL] });
  assertEquals([out.model, out.models], [SMALL, [MAIN, MAIN, SMALL]]);
  const all = await asked([], { down: new Set([MAIN, SMALL]) }, { standIns: [SMALL] });
  assertEquals([all.code, all.models], ['ai_failed', [MAIN, MAIN, SMALL, SMALL]]);
});

Deno.test('a small job leaves the main model alone', () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  // what stands in for the main one keeps its room for what people say as well
  const { model, standIns, maxTokens } = smallJob({ maxTokens: 900 });
  assertEquals([model, standIns, maxTokens], [SMALL, [THIRD], 900]);
  assertEquals(config.llm.standIns, [THIRD, SMALL]);
  Deno.env.set('LLM_FALLBACK_MODEL', 'some/other');
  assertEquals([smallJob().model, smallJob().standIns], ['some/other', []]);
  Deno.env.delete('LLM_FALLBACK_MODEL');
  Deno.env.delete('LLM_API_KEY');
});
