import { assert, assertEquals } from 'jsr:@std/assert@1';
import { planWithLlm, promptContext, withShortIds } from '../_shared/assistant/planner.ts';
import { PLAN_JSON_SCHEMA } from '../_shared/assistant/schema.ts';
import { NOW, makeState } from './fixtures.ts';

const EMPTY = {
  title: null, goal_id: null, session_id: null, commitment_id: null, reminder_id: null, start_local: null, from_date: null, until_date: null,
  duration_min: null, repeat_weekdays: null, scope: null, rule: null, mode: null, focus: null, lead_min: null, call_lead_min: null,
  question: null, options: null, expect_free: null,
};
const mum = (repeat_weekdays: unknown[], start_local = '2026-10-29T18:00') => ({
  reply_language: 'en', reply_text: 'Every week.', reply_tts: 'Every week.',
  actions: [{ ...EMPTY, type: 'add_reminder', summary: 'Mum', title: 'Call mum', start_local, repeat_weekdays }],
});

/** Stands in for the model: gives these answers one after the other; a number is an error status. */
async function planned(said: string, ...answers: unknown[]) {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const asked: { role: string; content: string }[][] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)).messages);
    const answer = answers.shift();
    return Promise.resolve(typeof answer === 'number'
      ? new Response('{"error":{"message":"busy"}}', { status: answer, headers: { 'retry-after': '60' } })
      : Response.json({ model: 'm', choices: [{ message: { content: JSON.stringify(answer) } }] }));
  }) as typeof fetch;
  try {
    const result = await planWithLlm(said, promptContext(makeState(), NOW));
    return { ...result, asked, days: result.plan.actions.map((a) => a.repeat_weekdays) };
  } finally {
    globalThis.fetch = real;
    Deno.env.delete('LLM_API_KEY');
  }
}

Deno.test('the model reads and writes the names of days: with numbers it was now and then a day off', async () => {
  const { asked, days } = await planned('Har jumeraat shaam 6 baje ammi ko phone karna yaad dilana', mum(['Thu']));
  assertEquals(days, [[4]]);
  const context = asked[0][0].content;
  assert(context.includes('"weekdays":["Mon","Tue","Wed","Thu"]'), 'the class in the context');
  assert(!/"weekdays":\[\d/.test(context), 'no numbers for days');
  const fields = PLAN_JSON_SCHEMA.properties.actions.items.properties;
  assertEquals(JSON.stringify(fields.repeat_weekdays).includes('"Thu"'), true);
  assertEquals(JSON.stringify(fields.rule).includes('"Thu"'), true);
  // its own plan, shown to it again with the answer to its question
  const { plan } = await planned('x', mum(['Mon', 'Thu'], '2026-10-26T18:00'));
  assertEquals(JSON.parse(JSON.stringify(withShortIds(plan, {}))).actions[0].repeat_weekdays, ['Mon', 'Thu']);
});

Deno.test('a first day that is none of the days it repeats on is asked about once', async () => {
  const slip = await planned('Har jumeraat shaam 6 baje ammi ko phone karna yaad dilana', mum(['Fri']), mum(['Thu']));
  assertEquals(slip.days, [[4]]);
  assertEquals(slip.asked.length, 2);
  assert(slip.asked[1].at(-1)!.content.includes('2026-10-29 is a Thu'), slip.asked[1].at(-1)!.content);

  // "every weekday from tomorrow", said on a Friday: that first day is only where it begins
  const weekdays = await planned('Every weekday from tomorrow', mum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], '2026-10-31T18:00'));
  assertEquals([weekdays.asked.length, weekdays.days], [1, [[1, 2, 3, 4, 5]]]);

  // the same again, or no second answer: better this plan, which they see before it is saved, than none
  const same = await planned('Every Friday', mum(['Fri']), mum(['Fri']));
  assertEquals([same.asked.length, same.days], [2, [[5]]]);
  const busy = await planned('Every Friday', mum(['Fri']), 400, 400, 400);
  assertEquals(busy.days, [[5]]);
});
