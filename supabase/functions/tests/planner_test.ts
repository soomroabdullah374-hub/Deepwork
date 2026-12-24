import { assert, assertEquals } from 'jsr:@std/assert@1';
import { planWithLlm, promptContext, withShortIds } from '../_shared/assistant/planner.ts';
import { PLAN_JSON_SCHEMA } from '../_shared/assistant/schema.ts';
import { makeState, NOW, S_MON26, S_SUN25, S_WED28 } from './fixtures.ts';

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

  // that Saturday is only where it begins
  const weekdays = await planned('Every weekday from Saturday', mum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], '2026-10-31T18:00'));
  assertEquals([weekdays.asked.length, weekdays.days], [1, [[1, 2, 3, 4, 5]]]);

  // the same again, or no second answer: better this plan, which they see before it is saved, than none
  const same = await planned('Every Friday', mum(['Fri']), mum(['Fri']));
  assertEquals([same.asked.length, same.days], [2, [[5]]]);
  const busy = await planned('Every Friday', mum(['Fri']), 400, 400, 400);
  assertEquals(busy.days, [[5]]);
});

Deno.test('a day they did not name is asked about once, in their words', async () => {
  const work = (start_local: string) => ({
    reply_language: 'en', reply_text: 'Added for tomorrow.', reply_tts: 'Added for tomorrow.',
    actions: [{ ...EMPTY, type: 'add_commitment', summary: 'Deep work', title: 'Deep work', start_local, duration_min: 120, focus: true }],
  });
  const slip = await planned('Deep work tomorrow 3 to 5 pm', work('2026-10-27T15:00'), work('2026-10-26T15:00'));
  assertEquals([slip.asked.length, slip.plan.actions[0].start_local], [2, '2026-10-26T15:00']);
  assert(slip.asked[1].at(-1)!.content.includes('They said "tomorrow", that is Mon 2026-10-26'), slip.asked[1].at(-1)!.content);
  assert(slip.asked[0][0].content.includes('tomorrow (kal) = Mon 2026-10-26'), 'the calendar');
  const right = await planned('Deep work tomorrow 3 to 5 pm', work('2026-10-26T15:00'));
  assertEquals(right.asked.length, 1);
});

Deno.test('a call and what it is about are one thing', async () => {
  const call = (title: string | null) => ({ ...EMPTY, type: 'add_reminder', summary: 'Call', title, start_local: '2026-10-25T18:30', mode: 'call' });
  const plan = (...actions: object[]) => ({ reply_language: 'en', reply_text: 'Sure.', reply_tts: 'Sure.', actions });
  const when = { ...EMPTY, type: 'clarify', summary: 'When', question: 'What time would you like the medicine reminder?' };
  const said = 'Call me at 6:30 tonight and remind me to take my medicine';
  const split = await planned(said, plan(call(null), when), plan(call('Take my medicine')));
  assertEquals([split.asked.length, split.plan.actions.map((a) => a.title)], [2, ['Take my medicine']]);
  assert(split.asked[1].at(-1)!.content.includes('one call at 18:30'), split.asked[1].at(-1)!.content);
  assertEquals((await planned(said, plan(call(null), call('Take my medicine')), plan(call('Take my medicine')))).plan.actions.length, 1);
  // the call is for their plan here: when to remind is a fair question
  const both = await planned('Call me at 6:30 tonight with my schedule, and remind me to take my medicine', plan(call(null), when));
  assertEquals([both.asked.length, both.plan.actions.length], [1, 2]);
  assertEquals((await planned(said, plan(call('Take my medicine')))).asked.length, 1);
});

Deno.test('something on their plan already is moved, not added a second time', async () => {
  const add = (title: string, start_local: string) => ({
    reply_language: 'ur-Latn', reply_text: 'Theek hai.', reply_tts: 'ٹھیک ہے۔',
    actions: [{ ...EMPTY, type: 'add_commitment', summary: title, title, start_local, duration_min: 60 }],
  });
  const move = {
    reply_language: 'ur-Latn', reply_text: 'Theek hai.', reply_tts: 'ٹھیک ہے۔',
    actions: [{ ...EMPTY, type: 'move_session', summary: 'Class', commitment_id: 'c1', from_date: '2026-10-26', start_local: '2026-10-26T16:00' }],
  };
  const slip = await planned('kal ki class 4 baje kar do', add('Training class', '2026-10-26T16:00'), move);
  assertEquals([slip.asked.length, slip.plan.actions[0].type, slip.plan.actions[0].start_local], [2, 'move_session', '2026-10-26T16:00']);
  assert(slip.asked[1].at(-1)!.content.includes('is on their plan that day already, at 14:00'), slip.asked[1].at(-1)!.content);
  // something new, a day without it, or one more on purpose
  for (const [said, plan] of [
    ['kal shaam 7 baje gym hai', add('Gym', '2026-10-26T19:00')],
    ['Friday 4 baje class hai', add('Training class', '2026-10-30T16:00')],
    ['kal 7 baje ek aur training class', add('Training class', '2026-10-26T19:00')],
    ['Add a training class tomorrow at 7 pm', add('Training class', '2026-10-26T19:00')],
  ] as const) assertEquals((await planned(said, plan)).asked.length, 1, said);
});

Deno.test('of the two days they name, one is where it is now: the right session is moved', async () => {
  const move = (what: Record<string, unknown>, start_local: string) => ({
    reply_language: 'ur-Latn', reply_text: 'Theek hai.', reply_tts: 'ٹھیک ہے۔',
    actions: [{ ...EMPTY, type: 'move_session', summary: 'AI session', start_local, ...what }],
  });
  const { ids } = promptContext(makeState(), NOW);
  const [tonight, monday, wednesday] = [S_SUN25, S_MON26, S_WED28].map((id) => ({ session_id: Object.keys(ids).find((k) => ids[k] === id) }));
  const slip = await planned('peer wala AI session budh ko shift kar do raat 9 baje', move(wednesday, '2026-10-28T21:00'), move(monday, '2026-10-28T21:00'));
  assertEquals([slip.asked.length, slip.plan.actions[0].session_id], [2, S_MON26]);
  assert(slip.asked[1].at(-1)!.content.includes('Yours is on Wed 2026-10-28 now and goes to Wed 2026-10-28'), slip.asked[1].at(-1)!.content);
  for (const [said, plan] of [
    ['peer wala AI session budh ko shift kar do raat 9 baje', move(monday, '2026-10-28T21:00')],
    ['aaj ka lab kal shift kar do', move(tonight, '2026-10-26T18:00')],
    ["Move Monday's session to 9", move(monday, '2026-10-26T21:00')],
    ['Aaj time nahi, kal wala session parson kar do', move(monday, '2026-10-27T20:00')],
    ['kal ki class Friday 3 baje kar do', move({ commitment_id: 'c1', from_date: '2026-10-26' }, '2026-10-30T15:00')],
  ] as const) assertEquals((await planned(said, plan)).asked.length, 1, said);
  const klass = await planned('kal ki class Friday 3 baje kar do', move({ commitment_id: 'c1', from_date: '2026-10-29' }, '2026-10-30T15:00'), move({ commitment_id: 'c1', from_date: '2026-10-26' }, '2026-10-30T15:00'));
  assertEquals([klass.asked.length, klass.plan.actions[0].from_date], [2, '2026-10-26']);
});

Deno.test('an English reply is read out in English', async () => {
  const say = (reply_language: string, reply_text: string, reply_tts: string) => ({ ...mum(['Thu']), reply_language, reply_text, reply_tts });
  const voice = async (answer: object) => (await planned('x', answer)).plan.reply_tts;
  assertEquals(await voice(say('en', 'Every Thursday at 6 pm.', 'ہر جمعرات شام چھ بجے۔')), 'Every Thursday at 6 pm.');
  assertEquals(await voice(say('en', 'Every Thursday at 6 pm.', 'Every Thursday at six.')), 'Every Thursday at six.');
  // here the language was the slip
  const { plan } = await planned('x', say('en', 'Har jumeraat shaam 6 baje.', 'ہر جمعرات شام چھ بجے۔'));
  assertEquals([plan.reply_language, plan.reply_tts], ['ur-Latn', 'ہر جمعرات شام چھ بجے۔']);
});
