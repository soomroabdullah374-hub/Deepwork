import { assert, assertEquals } from 'jsr:@std/assert@1';
import { capacity, draftPlan } from '../_shared/assistant/draft.ts';

// Fri 30 Oct 2026; Mon/Wed/Fri at an hour each
const base = { today: '2026-10-30', weekdays: [1, 3, 5], duration_min: 60 };

Deno.test('capacity counts sessions from tomorrow to the deadline', () => {
  // 2 Nov – 13 Nov: Mon, Wed, Fri twice
  assertEquals(capacity({ ...base, deadline: '2026-11-13' }), { sessions: 6, hours: 6, weeks: 2 });
});

Deno.test('capacity counts from a later start date', () => {
  // 9 Nov – 13 Nov: one Mon, Wed, Fri
  assertEquals(capacity({ ...base, start_date: '2026-11-09', deadline: '2026-11-13' }), { sessions: 3, hours: 3, weeks: 1 });
  // a start in the past or today counts from tomorrow, as without one
  assertEquals(capacity({ ...base, start_date: '2026-10-01', deadline: '2026-11-13' }).sessions, 6);
  assertEquals(capacity({ ...base, start_date: '2026-11-14', deadline: '2026-11-13' }).sessions, 0);
});

async function draft(answer: (model: string) => Response) {
  const real = globalThis.fetch;
  const models: string[] = [];
  globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    models.push(model);
    return Promise.resolve(answer(model));
  }) as typeof fetch;
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const t0 = Date.now();
  try {
    return { plan: await draftPlan({ ...base, title: 'Learn SQL', deadline: '2026-12-20' }), models, ms: Date.now() - t0 };
  } finally {
    globalThis.fetch = real;
    Deno.env.delete('LLM_API_KEY');
  }
}

Deno.test('the steps of a new goal are a small job: the main model is kept for what people say', async () => {
  const milestones = [{ title: 'Basics', est_sessions: 8 }, { title: 'Joins', est_sessions: 8 }];
  const out = await draft((model) => Response.json({ model, choices: [{ message: { content: JSON.stringify({ milestones, warning: null }) } }] }));
  assertEquals([out.plan.source, out.plan.milestones.map((m) => m.title), out.models], ['ai', ['Basics', 'Joins'], ['openai/gpt-oss-20b']]);
});

Deno.test('with no room left at the provider, a new goal gets its steps at once, from the template', async () => {
  const out = await draft(() => new Response('{"error":{"message":"rate limited"}}', { status: 429, headers: { 'retry-after': '800' } }));
  assertEquals(out.plan.source, 'template');
  assert(out.plan.milestones.length >= 2);
  assert(out.ms < 1000 && !out.models.includes('openai/gpt-oss-120b'), JSON.stringify(out.models));
});
