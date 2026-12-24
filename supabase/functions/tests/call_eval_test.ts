import { assert, assertEquals } from 'jsr:@std/assert@1';
import { usualAnswer } from '../_shared/assistant/answers.ts';
import { type CallAction, type CallReply, CallReplySchema } from '../_shared/assistant/call.ts';
import { CALL_CASES, callOf, carriedOut, scoreCall } from '../_shared/assistant/call_eval.ts';
import { EVAL_STATE } from '../_shared/assistant/eval.ts';

const reply = (action: Partial<CallAction>, over: Partial<CallReply> = {}): CallReply =>
  CallReplySchema.parse({ heard: 'x', reply: 'Okay.', action: { type: 'none', ...action }, end_call: false, ...over });

Deno.test('the right answer passes every case of the call exam, and nothing else does', () => {
  for (const c of CALL_CASES) {
    const { on, named, ...want } = c.want;
    const { items } = callOf(c);
    const item = on ? items.findIndex((b) => b.id === on) + 1 : null;
    assert(item !== 0, `${c.n}: there is no ${on}`);
    const right = { ...want, item, title: named ? 'It' : null };
    assert(scoreCall(c, carriedOut(c, reply(right))), `${c.n}: ${c.said}`);
    if (want.type !== 'none' && !c.orSays) assert(!scoreCall(c, carriedOut(c, reply({ type: 'none' }))), `${c.n}: nothing done`);
    if (want.time) assert(!scoreCall(c, carriedOut(c, reply({ ...right, time: '05:00', minutes: null }))), `${c.n}: another time`);
    // a time that was just offered brings its own day
    if (want.date && !c.offered) assert(!scoreCall(c, carriedOut(c, reply({ ...right, date: '2026-10-31' }))), `${c.n}: another day`);
  }
});

Deno.test('other ways to say the same pass as well', () => {
  const [first, later] = [CALL_CASES[0], CALL_CASES.find((c) => c.n === 11)!];
  // it only wrote down which time they asked for: the app then moves it
  assert(scoreCall(first, carriedOut(first, reply({}, { asked_date: '2026-10-25', asked_time: '20:30' }))));
  for (const a of [{ type: 'snooze', minutes: 30 }, { type: 'remind', minutes: 30 }, { type: 'remind', time: '17:45' }, { type: 'move', date: '2026-10-25', time: '17:45' }] as const) {
    assert(scoreCall(later, carriedOut(later, reply(a))), JSON.stringify(a));
  }
});

Deno.test('none of them is answered without a model', () => {
  const usual = CALL_CASES.filter((c) => usualAnswer(c.said, {
    now: new Date(EVAL_STATE.now), subject: callOf(c).subject, history: c.history,
    state: { ...EVAL_STATE, profile: { ...EVAL_STATE.profile, language: c.urdu ? 'ur-Latn' : 'en' } },
  }));
  assertEquals(usual.map((c) => `${c.n} ${c.said}`), []);
});
