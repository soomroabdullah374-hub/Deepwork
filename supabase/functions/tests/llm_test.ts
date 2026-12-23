import { assert, assertEquals } from 'jsr:@std/assert@1';
import { chatJson } from '../_shared/assistant/llm.ts';

// Stands in for the provider: rate-limited models answer 429 (once each, when `once`),
// missing ones 404, the rest answer.
function fakeProvider(
  limited: Set<string>,
  opts: { missing?: Set<string>; once?: boolean; retryAfter?: string; badOnce?: Set<string>; prompt?: number; perMinute?: number; needs?: number } = {},
) {
  const models: string[] = [];
  const caps: number[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    models.push(body.model);
    caps.push(body.max_completion_tokens ?? body.max_tokens);
    const asked = (opts.prompt ?? 0) + caps.at(-1)!;
    if (opts.perMinute && asked > opts.perMinute) {
      const message = `Request too large for model \`${body.model}\` in organization \`org_x\` service tier \`on_demand\` on tokens per minute (TPM): Limit ${opts.perMinute}, Requested ${asked}, please reduce your message size and try again.`;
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
        new Response('{"error":{"message":"rate limited"}}', { status: 429, headers: { 'retry-after': opts.retryAfter ?? '9' } }),
      );
    }
    return Promise.resolve(Response.json({ model: body.model, choices: [{ message: { content: '{"ok":true}' } }] }));
  }) as typeof fetch;
  return { models, caps, restore: () => (globalThis.fetch = real) };
}

Deno.test('on a call, a rate-limited model hands over to the fallback at once', async () => {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const provider = fakeProvider(new Set(['openai/gpt-oss-120b']));
  try {
    const t0 = Date.now();
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', {
      fallbackModel: 'openai/gpt-oss-20b',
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
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { fallbackModel: 'openai/gpt-oss-20b' });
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
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { fallbackModel: 'openai/gpt-oss-20b' });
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
    const out = await chatJson([{ role: 'user', content: 'hi' }], { type: 'object' }, 'test', { fallbackModel: 'openai/gpt-oss-20b' });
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
  const opts = { fallbackModel: 'openai/gpt-oss-20b', patienceMs: 4000, waitBudgetMs: 12_000 };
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
