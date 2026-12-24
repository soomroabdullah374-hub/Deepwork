import { assertEquals } from 'jsr:@std/assert@1';

type Env = typeof import('../_shared/env.ts');
type Answer = () => Promise<Response>;
const keys = (llm_api_key: string) => Response.json({ llm_api_key });

/** A server that has just started, with a Vault that answers like this, one answer after the other. */
async function fresh(answers: Answer[], act: (server: Env, reads: () => number) => Promise<void>): Promise<void> {
  const before = { fetch: globalThis.fetch, now: Date.now, error: console.error };
  let reads = 0;
  globalThis.fetch = () => answers[Math.min(reads++, answers.length - 1)]();
  console.error = () => {};
  Deno.env.set('SUPABASE_URL', 'http://vault.test');
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'x');
  try {
    await act(await import(`../_shared/env.ts?${crypto.randomUUID()}`), () => reads);
  } finally {
    globalThis.fetch = before.fetch;
    Date.now = before.now;
    console.error = before.error;
    Deno.env.delete('SUPABASE_URL');
    Deno.env.delete('SUPABASE_SERVICE_ROLE_KEY');
  }
}

Deno.test('two requests at once to a server that has just started: both have the keys', async () => {
  const slow = () => new Promise<Response>((done) => setTimeout(() => done(keys('a')), 20));
  await fresh([slow], async ({ config, loadSecrets }, reads) => {
    const request = async () => {
      await loadSecrets();
      return config.llm.apiKey;
    };
    assertEquals(await Promise.all([request(), request(), request()]), ['a', 'a', 'a']);
    assertEquals(reads(), 1);
  });
});

Deno.test('the Vault did not answer at first: the next request asks again', async () => {
  const down = () => Promise.resolve(new Response('', { status: 503 }));
  await fresh([down, () => Promise.reject(new TypeError('connection')), () => Promise.resolve(keys('a'))], async ({ config, loadSecrets }) => {
    await loadSecrets();
    assertEquals(config.llm.apiKey, undefined);
    await loadSecrets();
    await loadSecrets();
    assertEquals(config.llm.apiKey, 'a');
  });
});

Deno.test('the keys are read again after five minutes, and nobody waits for that', async () => {
  let answer = (_: Response) => {};
  const later = () => new Promise<Response>((done) => (answer = done));
  await fresh([() => Promise.resolve(keys('a')), later], async ({ config, loadSecrets }, reads) => {
    await loadSecrets();
    await loadSecrets();
    assertEquals(reads(), 1);
    const now = Date.now();
    Date.now = () => now + 5 * 60_000 + 1;
    await loadSecrets();
    await loadSecrets();
    assertEquals([config.llm.apiKey, reads()], ['a', 2]);
    answer(keys('b'));
    await new Promise((done) => setTimeout(done, 5));
    assertEquals(config.llm.apiKey, 'b');
  });
});
