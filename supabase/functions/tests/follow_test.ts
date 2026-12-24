import { assert, assertEquals } from 'jsr:@std/assert@1';
import { earlier, followUp, keepOpen, planNext, stillOpen } from '../_shared/assistant/follow.ts';
import { promptContext, sayAgainPlan } from '../_shared/assistant/planner.ts';
import { quickPlan } from '../_shared/assistant/quick.ts';
import { type Plan, type PlanAction, PlanSchema } from '../_shared/assistant/schema.ts';
import type { ResolvedAction } from '../_shared/assistant/resolve.ts';
import { makeState, NOW } from './fixtures.ts';

const plan = (reply_text: string, ...actions: Partial<PlanAction>[]): Plan =>
  PlanSchema.parse({ reply_language: 'en', reply_text, reply_tts: reply_text, actions });
const gym = { type: 'add_commitment', title: 'Gym', start_local: '2026-10-26T19:00', duration_min: 60 } as const;
const milk = { type: 'add_reminder', title: 'Buy milk', start_local: '2026-10-26T17:00' } as const;
const none = { type: 'none' } as const;
const waiting = plan('Gym tomorrow at 7 pm.', gym);

/** What is on the screen after they said something more: titles with their times. */
const after = (text: string, next: Plan, open = waiting) =>
  keepOpen(open, next, text).actions.map((a) => `${a.title ?? a.type} ${a.start_local?.slice(8) ?? ''}`.trim());

Deno.test('what waits for a yes does not get lost when they add something', () => {
  // the model forgot the gym
  assertEquals(after('Yes, and remind me to buy milk at 5', plan('Milk at 5 pm.', milk)), ['Gym 26T19:00', 'Buy milk 26T17:00']);
  assertEquals(after('Remind me to buy milk at 5', plan('Milk at 5 pm.', milk)), ['Gym 26T19:00', 'Buy milk 26T17:00']);
  assertEquals(after('aur doodh lana yaad dilana 5 baje', plan('Doodh.', milk)), ['Gym 26T19:00', 'Buy milk 26T17:00']);
  // it did not: nothing is there twice
  assertEquals(after('And remind me to buy milk at 5', plan('Both.', gym, milk)), ['Gym 26T19:00', 'Buy milk 26T17:00']);
  assertEquals(after('8 pm, and also milk at 5', plan('Both.', { ...gym, start_local: '2026-10-26T20:00' }, milk)), ['Gym 26T20:00', 'Buy milk 26T17:00']);
  // the same again on another day is one more
  assertEquals(after('and also on Friday', plan('Friday too.', { ...gym, start_local: '2026-10-30T19:00' })), ['Gym 26T19:00', 'Gym 30T19:00']);
});

Deno.test('it also stays when they ask something else, or could not be understood', () => {
  const day = { type: 'show_schedule', start_local: '2026-10-26T00:00' } as const;
  assertEquals(after('What do I have tomorrow?', plan('Here is tomorrow.', day)), ['Gym 26T19:00', 'show_schedule 26T00:00']);
  assertEquals(after('hmm', plan('Hm?', none)), ['Gym 26T19:00']);
  // no question of its own: then "yes" still means the gym
  for (const language of ['en', 'ur-Latn'] as const) assertEquals(after('hmm', sayAgainPlan(language)), ['Gym 26T19:00']);
  const again = [keepOpen(waiting, sayAgainPlan('en'), 'hmm'), keepOpen(waiting, sayAgainPlan('ur-Latn'), 'hmm')];
  assertEquals(again.flatMap((p) => [p.reply_text, p.reply_tts]), [
    "Sorry, I didn't catch that.", "Sorry, I didn't catch that.", 'Maaf kijiye, main samajh nahi saka.', 'معاف کیجیے، میں سمجھ نہیں سکا۔',
  ]);
  assertEquals(after('Add a class', plan('What time?', { type: 'clarify', question: 'What time is the class?' })), ['Gym 26T19:00', 'clarify']);
});

Deno.test('a correction changes it, and what they take back is gone', () => {
  const at8 = plan('Gym at 8.', { ...gym, start_local: '2026-10-26T20:00' });
  for (const text of ['No, make it 8', 'at 8', '8 baje', 'nahi 8 baje karo']) assertEquals(after(text, at8), ['Gym 26T20:00'], text);
  assertEquals(after('swimming', plan('Swimming.', { ...gym, title: 'Swimming' })), ['Swimming 26T19:00']);
  assertEquals(after('Forget the gym', plan('Okay.', none)), ['none']);
  assertEquals(after('gym rehne do, doodh yaad dilana 5 baje', plan('Doodh.', milk)), ['Buy milk 26T17:00']);
  assertEquals(after('جم رہنے دو', plan('Theek hai.', none)), ['none']);
  assertEquals(after('No, just a reminder for it', plan('A reminder.', { type: 'add_reminder', title: 'Gym', start_local: '2026-10-26T19:00' })), ['Gym 26T19:00']);
});

Deno.test('"call me now" in between is only that: it must ring at once', () => {
  const call = { type: 'add_reminder', summary: 'Call you now', mode: 'call' } as const;
  assertEquals(after('Call me now', plan('Calling you now.', gym, call)), ['add_reminder']);
  assertEquals(after('Call me', quickPlan('Call me and tell me my schedule', '2026-10-25')!), ['add_reminder']);
  assertEquals(after('Start my case study now', plan('Starting.', { type: 'start_now', goal_id: 'g' })), ['start_now']);
  // together with something new it is saved first
  assertEquals(after('Remind me about milk at 5 and call me now', plan('Okay.', milk, call)), ['Gym 26T19:00', 'Buy milk 26T17:00', 'add_reminder']);
});

Deno.test('two changes of the same goal or setting are told apart', () => {
  const lab = (start_local: string) => ({ type: 'add_session', goal_id: 'g_cloud', start_local }) as const;
  assertEquals(after('and another one on Saturday', plan('Saturday.', lab('2026-10-31T20:00')), plan('', lab('2026-10-30T20:00'))), ['add_session 30T20:00', 'add_session 31T20:00']);
  assertEquals(after('Saturday', plan('Saturday.', lab('2026-10-31T20:00')), plan('', lab('2026-10-30T20:00'))), ['add_session 31T20:00']);
  const lead = (lead_min: number) => ({ type: 'set_alerts', lead_min }) as const;
  assertEquals(keepOpen(plan('', lead(15)), plan('20.', lead(20)), '20 minutes').actions.map((a) => a.lead_min), [20]);
});

Deno.test('only what they still want of the earlier plan goes on', () => {
  const three = plan('Three things.', gym, milk, { type: 'show_schedule', start_local: '2026-10-26T00:00' }, { type: 'clarify', question: 'When?' }, { ...milk, title: 'Past' });
  const checks = [
    { type: 'add_commitment', status: 'clash' }, { type: 'add_reminder', status: 'ok' }, { type: 'show_schedule', status: 'info' },
    { type: 'clarify', status: 'needs_answer' }, { type: 'add_reminder', status: 'invalid' },
  ] as ResolvedAction[];
  const titles = (p?: Plan) => p?.actions.map((a) => a.title ?? a.type);
  assertEquals(titles(stillOpen(three, checks, [])), ['Gym', 'Buy milk', 'clarify']);
  assertEquals(titles(stillOpen(three, checks, [1])), ['Gym', 'clarify']);

  const run = { transcript: 'x', plan: three, checks, applied_at: null, undone_at: null };
  assertEquals([earlier(run, [1]).now, titles(earlier(run, [1]).plan)], ['waiting', ['Gym', 'clarify']]);
  assertEquals(earlier({ ...run, applied_at: '2026-10-25T12:00:00Z' }, []).now, 'done');
  // "What do I have tomorrow?" "Cancel the second one."
  assertEquals(earlier({ ...run, plan: plan('Tomorrow.', three.actions[2]), checks: [checks[2]] }, []).now, 'done');
  // they said no, or took it back after it was saved; "then make it 8" still means that gym
  const gone = [
    earlier(run, [0, 1, 3]),
    earlier({ ...run, applied_at: '2026-10-25T12:00:00Z', undone_at: '2026-10-25T12:00:05Z' }, []),
    earlier({ ...run, plan: plan('Past.', three.actions[4]), checks: [checks[4]] }, []), // or it could not be done
  ];
  assertEquals(gone.map((e) => [e.now, e.plan.actions.length]), [['gone', 5], ['gone', 5], ['gone', 1]]);
});

Deno.test('the model reads the earlier request with its plan, and whether it is saved', () => {
  const open = followUp({ transcript: 'Gym tomorrow at 7', plan: waiting, now: 'waiting' }, 'no, make it 8', {});
  assertEquals(open.history.map((m) => m.role), ['user', 'assistant']);
  assertEquals(open.history[0].content, 'Gym tomorrow at 7');
  assertEquals(JSON.parse(String(open.history[1].content)).actions[0].start_local, '2026-10-26T19:00');
  assert(open.text.includes('no, make it 8') && open.text.includes('whole plan'), open.text);
  assertEquals(open.said, 'Gym tomorrow at 7\nno, make it 8'); // the days and times they named count for both
  const saved = followUp({ transcript: 'Gym tomorrow at 7', plan: waiting, now: 'done' }, 'make it 8', {});
  assert(saved.text.includes('saved') && saved.text.includes('only'), saved.text);
  assertEquals(saved.said, 'make it 8');
  // the day they named first still counts when they name only a new time
  const gone = followUp({ transcript: 'Gym tomorrow at 7', plan: waiting, now: 'gone' }, 'then at 8', {});
  assert(gone.text.includes('nothing of it is saved') && !gone.text.includes('still stands'), gone.text);
  assertEquals(gone.said, 'Gym tomorrow at 7\nthen at 8');
});

/** What they say while `before` waits for a yes; the model gives these answers one after the other. */
async function goesOn(before: Plan, text: string, ...answers: Plan[]) {
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)).messages.at(-1).content);
    return Promise.resolve(Response.json({ model: 'm', choices: [{ message: { content: JSON.stringify(answers.shift()) } }] }));
  }) as typeof fetch;
  try {
    const { plan } = await planNext({ transcript: 'x', plan: before, now: 'waiting' }, text, promptContext(makeState(), NOW));
    return { asked, left: plan.actions.map((a) => a.title ?? a.type) };
  } finally {
    globalThis.fetch = real;
    Deno.env.delete('LLM_API_KEY');
  }
}

Deno.test('they take something back and the answer is the same plan again: it is asked for once more', async () => {
  // as the database keeps it: the same plan with its fields in another order
  const both = JSON.parse(JSON.stringify(plan('Both.', gym, milk)), (_, v) => v && !Array.isArray(v) && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse()) : v);
  const again = plan('Gym and milk are on your plan.', { ...gym, summary: 'Gym' }, milk);
  const onlyMilk = plan('Only the milk then.', milk);
  for (const text of ['gym rehne do', 'Forget the gym', 'جم رہنے دو']) {
    const { asked, left } = await goesOn(both, text, again, onlyMilk);
    assertEquals([asked.length, left], [2, ['Buy milk']], text);
    assert(asked[1].includes(text), asked[1]);
  }
  // still the same: then it is this one, which they see before it is saved
  assertEquals((await goesOn(both, 'gym rehne do', again, again)).left, ['Gym', 'Buy milk']);
  // it did change something, or they took nothing back
  assertEquals((await goesOn(both, 'gym rehne do', onlyMilk)).asked.length, 1);
  assertEquals((await goesOn(both, 'No, make it two hours', plan('Two hours.', { ...gym, duration_min: 120 }, milk))).asked.length, 1);
  assertEquals((await goesOn(both, 'hmm', again)).asked.length, 1);
});
