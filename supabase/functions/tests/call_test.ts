import { assert, assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  actionKey,
  askedMove,
  type CallAction,
  callContext,
  callItems,
  callReply,
  type CallReply,
  CallReplySchema,
  type CallScope,
  type CallSubject,
  callSystemPrompt,
  callTurn,
  callUserMessage,
  doneFrom,
  holdOffer,
  holdRepeat,
  languageOf,
  matchOffered,
  offeredFrom,
  pickFreeTimes,
  runCallAction,
  type TurnInput,
} from '../_shared/assistant/call.ts';
import { forVoice } from '../_shared/assistant/script.ts';
import { HttpError } from '../_shared/http.ts';
import type { AppState, Block } from '../_shared/state.ts';
import { G_AI, G_CLOUD, makeState, NOW, S_MON26, S_SUN25 } from './fixtures.ts';

// NOW is Sunday 25 October 2026, 17:15 in Karachi. On the plan: today 18:00 Cloud labs (1),
// tomorrow 14:00 Training class (2) and 20:00 AI Agent project (3).
const action = (a: Partial<CallAction>): CallAction => ({
  type: 'none', item: null, minutes: null, date: null, time: null, title: null, focus: null, request: null, ...a,
});
const reply = (over: Partial<CallReply> = {}): CallReply => ({
  heard: '', reply: 'Okay.', reply_voice: 'Okay.', asked_date: null, asked_time: null, action: action({}), end_call: false, ...over,
});

function fakeCallDb(opts: { clash?: boolean; free?: string[] } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    /** What was changed, without the lookups. */
    changes: () => calls.filter((c) => c.fn !== 'free_slots' && c.fn !== 'check_slots'),
    // deno-lint-ignore require-await
    async rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
      calls.push({ fn, args });
      if (fn === 'free_slots') return (opts.free ?? []).map((starts_at) => ({ starts_at })) as T;
      if (fn === 'check_slots') return (args.p_slots as unknown[]).map((_, index) => ({ index, clash: null })) as T;
      const busy = (fn === 'block_action' && (args.p_action === 'move' || args.p_action === 'snooze')) || fn === 'save_commitment' || fn === 'add_session';
      if (opts.clash && busy) {
        throw new HttpError(409, 'clash', 'That time is taken.', {
          with: { title: 'Training class', starts_at: '2026-10-26T09:00:00Z', ends_at: '2026-10-26T12:00:00Z' },
        });
      }
      return {} as T;
    },
    // deno-lint-ignore require-await
    async insert<T>(table: string, row: Record<string, unknown>): Promise<T> {
      calls.push({ fn: `insert ${table}`, args: row });
      return { id: '30000000-0000-4000-8000-000000000009' } as T;
    },
  };
}

const DAY: CallSubject = { about: 'day', block: null, note: null };
const aboutBlock = (block: Block): CallSubject => ({ about: 'block', block, note: null });
/** A call 15 minutes before "Take medicine" at 17:30. */
const MEDICINE: CallScope = { subject: { about: 'note', block: null, note: 'Take medicine', at: '2026-10-25T12:30:00Z' }, items: [] };

function setup(romanUrdu = false) {
  const state: AppState = makeState();
  if (romanUrdu) state.profile = { ...state.profile, language: 'ur-Latn' };
  const block = state.blocks.find((b) => b.id === S_SUN25)!;
  const scope: CallScope = { subject: aboutBlock(block), items: callItems(state, NOW, block) };
  const day: CallScope = { subject: DAY, items: callItems(state, NOW) };
  return { state, block, scope, day };
}

Deno.test('the call knows what it is about, the time left and what else is on', () => {
  const { state, block } = setup(true);
  const c = callContext(state, aboutBlock(block), NOW, ['2026-10-25T16:30:00Z']);
  assertEquals(c.romanUrdu, true);
  assertEquals(c.subject, { item: 1, title: 'Cloud Data Engineering labs', kind: 'session', minutesUntil: 45, why: null });
  assertEquals(c.plan, [
    'today 18:00–19:00 Cloud Data Engineering labs (focus session)',
    'tomorrow 14:00–17:00 Training class',
    'tomorrow 20:00–21:30 Finish AI Agent portfolio project (focus session)',
  ]);
  assertEquals(c.later[0], 'Tue 2026-10-27: 09:00 Write the freelance case study, 14:00 Training class');
  assertEquals(c.freeTimes, ['today 21:30']);
  const prompt = callSystemPrompt(c);
  assertStringIncludes(prompt, 'Roman Urdu');
  assertStringIncludes(prompt, 'You called because the focus session "Cloud Data Engineering labs" (item 1) starts in 45 minutes.');
  assertStringIncludes(prompt, '2. tomorrow 14:00–17:00 Training class');
  assertStringIncludes(prompt, 'Urdu script');
  assertStringIncludes(callSystemPrompt({ ...c, romanUrdu: false }), 'simple, friendly English');
});

// The provider remembers a beginning it has seen before: from the second turn on only what is
// new counts against the minute's limit, so a call doesn't run into it.
Deno.test('during a call only the end of what the agent is told changes', () => {
  const { state, block } = setup(true);
  const first = callSystemPrompt(callContext(state, aboutBlock(block), NOW, ['2026-10-25T16:30:00Z']));
  const later = callSystemPrompt(callContext(state, aboutBlock(block), new Date(NOW.getTime() + 90_000), ['2026-10-25T17:00:00Z'], ['2026-10-26T20:00']));
  let same = 0;
  while (same < first.length && first[same] === later[same]) same++;
  assert(same > first.length * 0.75, `only ${same} of ${first.length} characters are the same`);
});

Deno.test('a call about the day, a reminder or nothing has the whole plan too', () => {
  const { state } = setup();
  state.reminders = [
    { id: 'r1', title: 'Take medicine', about: 'note', mode: 'call', at_time: '21:00:00', on_date: null, weekdays: [0, 1, 2, 3, 4, 5, 6], enabled: true, created_by: 'app', created_at: '' },
    { id: 'r2', title: 'My schedule', about: 'schedule', mode: 'call', at_time: '17:30:00', on_date: '2026-10-26', weekdays: [], enabled: true, created_by: 'app', created_at: '' },
    { id: 'r3', title: 'Off', about: 'note', mode: 'call', at_time: '08:00:00', on_date: null, weekdays: [1], enabled: false, created_by: 'app', created_at: '' },
  ] as AppState['reminders'];
  const day = callSystemPrompt(callContext(state, DAY, NOW, []));
  assertStringIncludes(day, 'You called to tell them their plan');
  assertStringIncludes(day, '1. today 18:00–19:00 Cloud Data Engineering labs (focus session)');
  assertStringIncludes(day, 'Calls and reminders they already set: every day 21:00 "Take medicine"; tomorrow 17:30 their plan.');
  assertStringIncludes(day, 'ask if there is anything else');
  const note = callSystemPrompt(callContext(state, { about: 'note', block: null, note: 'Call the doctor' }, NOW, []));
  assertStringIncludes(note, 'asked you to remind them: "Call the doctor"');
  assertStringIncludes(note, 'end the call warmly');
  const timed = (at: string) => callSystemPrompt(callContext(state, { ...MEDICINE.subject, at }, NOW, []));
  assertStringIncludes(timed('2026-10-25T12:30:00Z'), 'You called because they asked you to remind them: "Take medicine", at 17:30, in 15 minutes.');
  assertStringIncludes(timed('2026-10-25T12:15:00Z'), '"Take medicine", at 17:15, now.');
  assertStringIncludes(timed('2026-10-25T12:05:00Z'), '"Take medicine", at 17:05, 10 minutes ago.');
  assertStringIncludes(callSystemPrompt(callContext(state, { about: 'test', block: null, note: null }, NOW, [])), 'to try out how your calls work');
  // an empty calendar is fine as well
  assertStringIncludes(callSystemPrompt(callContext({ ...state, blocks: [], goals: [], reminders: [] }, DAY, NOW, [])), 'Their plan for today and tomorrow: nothing.');
});

Deno.test('what they missed today can be named, what is over or far off is not in the list', () => {
  const { state, block } = setup();
  const missed = { ...block, id: 'missed', title: 'Morning reading', status: 'missed' as const, starts_at: '2026-10-25T04:00:00Z', ends_at: '2026-10-25T05:00:00Z' };
  const done = { ...missed, id: 'done', title: 'Walk', status: 'done' as const };
  const running = { ...missed, id: 'running', title: 'Reading', status: 'in_progress' as const, starts_at: '2026-10-25T12:00:00Z', ends_at: '2026-10-25T12:45:00Z' };
  state.blocks = [...state.blocks, missed, done, running];
  const c = callContext(state, DAY, NOW, []);
  assertEquals(c.plan.slice(0, 3), [
    'today 09:00–10:00 Morning reading (focus session, missed)',
    'today 17:00–17:45 Reading (focus session, running now)',
    'today 18:00–19:00 Cloud Data Engineering labs (focus session)',
  ]);
  // what the call is about is always in it, also when it is over
  assert(callItems(state, NOW, done).includes(done));
});

Deno.test('names they keep private are not spoken', () => {
  const { state, block } = setup();
  state.profile = { ...state.profile, hide_titles: true };
  const prompt = callSystemPrompt(callContext(state, aboutBlock(block), NOW, []));
  assertStringIncludes(prompt, 'never say one aloud');
  assertStringIncludes(prompt, '"your focus session" (item 1)');
});

Deno.test('the first turn opens the call; later turns carry the whole call', () => {
  assertStringIncludes(callUserMessage([], null), 'just answered');
  const msg = callUserMessage([{ who: 'agent', text: 'Salam! Session 6 baje hai.' }, { who: 'user', text: 'haan' }], 'das minute baad');
  assertStringIncludes(msg, 'You: Salam! Session 6 baje hai.');
  assertStringIncludes(msg, 'They: haan');
  assertStringIncludes(msg, 'They now say: "das minute baad"');
});

Deno.test('model output is normalised, not thrown away', () => {
  const r = CallReplySchema.parse({
    heard: 'das minute baad',
    reply: '  Theek hai, das minute baad.  ',
    action: { type: 'later', item: '2', minutes: 10, date: null, time: '8:30', request: null },
    end_call: 'yes',
  });
  assertEquals(r.reply, 'Theek hai, das minute baad.');
  assertEquals(r.action.type, 'none');
  assertEquals(r.action.item, null);
  assertEquals(r.action.time, '08:30');
  assertEquals(r.end_call, false);
  assertEquals(r.reply_voice, '');
});

Deno.test('start, later, skip and done go straight to what the call is about', async () => {
  const { state, block, scope } = setup();
  for (const [a, expected] of [
    [action({ type: 'start' }), { p_action: 'start', p: {} }],
    [action({ type: 'snooze', minutes: 200 }), { p_action: 'snooze', p: { minutes: 120 } }],
    [action({ type: 'snooze' }), { p_action: 'snooze', p: { minutes: 10 } }],
    [action({ type: 'skip' }), { p_action: 'skip', p: {} }],
    [action({ type: 'skip', request: 'Not feeling well' }), { p_action: 'skip', p: { reason: 'Not feeling well' } }],
    [action({ type: 'done' }), { p_action: 'finish', p: {} }],
  ] as const) {
    const db = fakeCallDb();
    const out = await runCallAction(a, { db, state, now: NOW, ...scope });
    assertEquals(out, { ok: true, changed: true, block_id: block.id });
    assertEquals(db.calls, [{ fn: 'block_action', args: { p_id: block.id, ...expected } }]);
  }
});

Deno.test('anything on the plan can be named by its number', async () => {
  const { state, scope, day } = setup();
  const training = day.items[1];
  assertEquals([training.title, day.items[2].id], ['Training class', S_MON26]);
  const db = fakeCallDb();
  assertEquals(await runCallAction(action({ type: 'skip', item: 2 }), { db, state, now: NOW, ...scope }), { ok: true, changed: true, block_id: training.id });
  await runCallAction(action({ type: 'snooze', item: 3, minutes: 30 }), { db, state, now: NOW, ...day });
  assertEquals(db.calls.map((c) => [c.args.p_id, c.args.p_action]), [[training.id, 'skip'], [S_MON26, 'snooze']]);

  // a class has no timer: starting it is fine and changes nothing
  const none = fakeCallDb();
  assertEquals(await runCallAction(action({ type: 'start', item: 2 }), { db: none, state, now: NOW, ...day }), { ok: true, changed: false, block_id: training.id });
  // on a call about the day it has to be clear which one is meant
  for (const item of [null, 9]) {
    const out = await runCallAction(action({ type: 'skip', item }), { db: none, state, now: NOW, ...day });
    assertEquals(out.ok, false);
    assertStringIncludes(out.problem!, 'which item');
  }
  assertEquals(none.calls, []);
});

Deno.test('another time is local time; a taken time comes back as a problem to explain', async () => {
  const { state, block, scope } = setup();
  const db = fakeCallDb();
  const out = await runCallAction(action({ type: 'move', date: '2026-10-25', time: '21:30' }), { db, state, now: NOW, ...scope });
  assertEquals(out.ok, true);
  assertEquals(db.calls[0].args, { p_id: block.id, p_action: 'move', p: { starts_at: '2026-10-25T16:30:00.000Z' } });

  // 10:00 Karachi tomorrow is taken: the agent hears what, and the free times just before and after
  const busy = fakeCallDb({
    clash: true,
    free: ['2026-10-26T03:00:00Z', '2026-10-26T04:00:00Z', '2026-10-26T06:00:00Z', '2026-10-26T07:00:00Z'],
  });
  const clash = await runCallAction(action({ type: 'move', date: '2026-10-26', time: '10:00' }), { db: busy, state, now: NOW, ...scope });
  assertEquals(clash.ok, false);
  assertEquals(clash.changed, false);
  assertEquals(clash.problem, 'that time is taken by Training class (tomorrow 14:00–17:00); free near then: tomorrow 09:00, tomorrow 11:00');
  assertEquals(clash.offered, ['2026-10-26T09:00', '2026-10-26T11:00']);
  const asked = busy.calls.find((c) => c.fn === 'free_slots')!.args;
  assertEquals([asked.p_duration_min, asked.p_ignore, asked.p_step_min], [60, block.id, 15]);

  // nothing free nearby: just the clash
  const full = await runCallAction(action({ type: 'move', date: '2026-10-26', time: '10:00' }), { db: fakeCallDb({ clash: true }), state, now: NOW, ...scope });
  assertEquals(full.problem, 'that time is taken by Training class (tomorrow 14:00–17:00)');

  const missing = await runCallAction(action({ type: 'move', date: '2026-10-26' }), { db, state, now: NOW, ...scope });
  assertEquals(missing.ok, false);
});

Deno.test('a session that is already done is not started again', async () => {
  const { state, block } = setup();
  const over = { ...block, status: 'done' as const };
  const db = fakeCallDb();
  const out = await runCallAction(action({ type: 'start' }), { db, state, now: NOW, subject: aboutBlock(over), items: [over] });
  assertEquals(out, { ok: true, changed: false, block_id: block.id });
  assertEquals(db.calls.length, 0);
});

Deno.test('free times on offer: the soonest an hour apart, and the one nearest the same time tomorrow', () => {
  // the session is today 18:00 Karachi (13:00Z)
  const block = { starts_at: '2026-10-25T13:00:00Z' };
  const free = [
    '2026-10-26T15:30:00Z', // tomorrow 20:30
    '2026-10-25T16:30:00Z', // today 21:30
    '2026-10-26T03:00:00Z', // tomorrow 08:00
    '2026-10-25T17:00:00Z', // today 22:00
    '2026-10-26T12:30:00Z', // tomorrow 17:30, nearest to 18:00
    '2026-10-26T13:30:00Z', // tomorrow 18:30
  ];
  // 22:00 is only half an hour after 21:30, so the next one is tomorrow 08:00
  assertEquals(pickFreeTimes(free, block), ['2026-10-25T16:30:00Z', '2026-10-26T03:00:00Z', '2026-10-26T12:30:00Z']);
  // the soonest three, then tomorrow 17:30 for "kal isi waqt"
  const spread = ['2026-10-25T16:30:00Z', '2026-10-26T03:00:00Z', '2026-10-26T05:00:00Z', '2026-10-26T12:30:00Z'];
  assertEquals(pickFreeTimes(spread, block), spread);
  // nothing within 3 hours of that time tomorrow (22:30 is 4.5 hours off): just the soonest
  const later = ['2026-10-25T16:30:00Z', '2026-10-26T03:00:00Z', '2026-10-26T05:00:00Z', '2026-10-26T17:30:00Z'];
  assertEquals(pickFreeTimes(later, block), ['2026-10-25T16:30:00Z', '2026-10-26T03:00:00Z', '2026-10-26T05:00:00Z']);
  assertEquals(pickFreeTimes([], block), []);
  // every 15 minutes free: an hour apart, not 21:30, 21:45, 22:00
  const quarterHours = ['2026-10-25T16:30:00Z', '2026-10-25T16:45:00Z', '2026-10-25T17:00:00Z', '2026-10-25T17:30:00Z', '2026-10-26T02:00:00Z'];
  assertEquals(pickFreeTimes(quarterHours, block), ['2026-10-25T16:30:00Z', '2026-10-25T17:30:00Z', '2026-10-26T02:00:00Z']);
  // a call that is not about one thing: just the soonest
  assertEquals(pickFreeTimes(spread, null), spread.slice(0, 3));
});

Deno.test('adding something once is saved straight away', async () => {
  const { state, scope } = setup();
  const db = fakeCallDb();
  const gym = action({ type: 'add', title: 'Gym', date: '2026-10-26', time: '19:00', minutes: null });
  assertEquals(await runCallAction(gym, { db, state, now: NOW, ...scope }), { ok: true, changed: true });
  assertEquals(db.calls, [{
    fn: 'save_commitment',
    args: { p: { title: 'Gym', focus: false, weekdays: [], start_time: '19:00', duration_min: 60, one_off_date: '2026-10-26', starts_on: null } },
  }]);

  // a taken time: what is in the way, and the free times either side for that length
  const busy = fakeCallDb({ clash: true, free: ['2026-10-26T08:00:00Z', '2026-10-26T12:30:00Z', '2026-10-26T15:00:00Z'] });
  const out = await runCallAction(action({ ...gym, minutes: 45 }), { db: busy, state, now: NOW, ...scope });
  assertEquals(out.ok, false);
  assertEquals(out.problem, 'that time is taken by Training class (tomorrow 14:00–17:00); free near then: tomorrow 17:30, tomorrow 20:00');
  const asked = busy.calls.find((c) => c.fn === 'free_slots')!.args;
  assertEquals([asked.p_duration_min, asked.p_ignore], [45, null]);

  // nothing is saved without a title, a day and a time, or in the past
  for (const bad of [{ title: null }, { date: null }, { time: '16:00', date: '2026-10-25' }]) {
    const none = fakeCallDb();
    const r = await runCallAction(action({ ...gym, ...bad }), { db: none, state, now: NOW, ...scope });
    assertEquals(r.ok, false);
    assertEquals(none.calls.length, 0);
  }
});

Deno.test('study gets a timer, and one more session for a goal counts for that goal', async () => {
  const { state, day } = setup();
  const run = async (a: Partial<CallAction>) => {
    const db = fakeCallDb();
    await runCallAction(action({ type: 'add', date: '2026-10-26', time: '10:00', ...a }), { db, state, now: NOW, ...day });
    return db.calls[0];
  };
  const study = await run({ title: 'Read chapter 3', focus: true, minutes: 45 });
  assertEquals([study.fn, (study.args.p as Record<string, unknown>).focus], ['save_commitment', true]);
  // the goal's own name, or a clear part of it for deep work; the goal's usual length
  const named = await run({ title: 'finish ai agent portfolio project' });
  assertEquals(named, { fn: 'add_session', args: { p: { goal_id: G_AI, starts_at: '2026-10-26T05:00:00.000Z', minutes: 90 } } });
  const part = await run({ title: 'Cloud data engineering', focus: true, minutes: 30 });
  assertEquals(part.args, { p: { goal_id: G_CLOUD, starts_at: '2026-10-26T05:00:00.000Z', minutes: 30 } });
  // but a class that merely shares a word is a commitment
  assertEquals((await run({ title: 'Portfolio review with Ali' })).fn, 'save_commitment');
});

Deno.test('"call me at 5" sets a call and takes no time on the calendar', async () => {
  const { state, scope, day } = setup();
  const remind = async (a: Partial<CallAction>, on: CallScope = day, now = NOW) => {
    const db = fakeCallDb();
    const out = await runCallAction(action({ type: 'remind', ...a }), { db, state, now, ...on });
    return { out, p: db.calls[0]?.args.p as Record<string, unknown> | undefined, fn: db.calls[0]?.fn };
  };
  // it is 17:15: "at 7" is today, "at 5" is tomorrow, and a named day stands
  const seven = await remind({ title: 'Call the doctor', time: '19:00' });
  assertEquals(seven.fn, 'save_reminder');
  assertEquals(seven.out, { ok: true, changed: true });
  // they said when to call: it rings exactly then, not before it
  assertEquals(seven.p, { title: 'Call the doctor', about: 'note', mode: 'call', on_date: '2026-10-25', at_time: '19:00', weekdays: [], lead_min: 0, call_lead_min: 0 });
  assertEquals((await remind({ title: 'Medicine', time: '17:00' })).p!.on_date, '2026-10-26');
  assertEquals((await remind({ title: 'Medicine', date: '2026-10-28', time: '17:00' })).p!.on_date, '2026-10-28');
  // for nothing in particular: DeepWork tells the plan then, like a schedule call set in the app
  const plan = await remind({ time: '20:00' });
  assertEquals([plan.p!.about, plan.p!.title], ['schedule', 'My schedule']);
  // "in 20 minutes": never a minute early
  const soon = await remind({ minutes: 20 }, scope, new Date('2026-10-25T12:15:20Z'));
  assertEquals([soon.p!.on_date, soon.p!.at_time], ['2026-10-25', '17:36']);
  // over midnight
  assertEquals((await remind({ minutes: 60 }, day, new Date('2026-10-25T18:30:00Z'))).p!.on_date, '2026-10-26');
  // "again in 10 minutes" on a call about their own reminder is about the same thing
  const again = await remind({ minutes: 10 }, MEDICINE);
  assertEquals([again.p!.about, again.p!.title], ['note', 'Take medicine']);
  // no time, or a time that is over
  assertStringIncludes((await remind({ title: 'x' })).out.problem!, 'missing');
  assertStringIncludes((await remind({ title: 'x', date: '2026-10-25', time: '09:00' })).out.problem!, 'passed');
});

Deno.test('on a call about their own reminder, "I took it" and "later" are about that reminder', async () => {
  const { state } = setup();
  const turn = async (a: Partial<CallAction>) => {
    const db = fakeCallDb();
    const out = await callTurn(
      { db, state, now: NOW, subject: MEDICINE.subject, history: [], said: 'x', pending: null, readsPlan: true },
      () => Promise.resolve(reply({ action: action(a), end_call: true })),
    );
    return { out, changes: db.changes() };
  };
  // the phone puts it away by itself: nothing to look for on the calendar, and no "which one?"
  for (const type of ['done', 'skip'] as const) {
    const { out, changes } = await turn({ type });
    assertEquals([out.action?.type, out.action?.ok, out.action?.block_id, out.changed, out.end_call], [type, true, null, false, true]);
    assertEquals([out.action?.finished, changes], [true, []]);
  }
  // it is settled, so the call is over without another "anything else?"; a question gets its answer
  const settled = async (text: string) =>
    (await callTurn(
      { db: fakeCallDb(), state, now: NOW, subject: MEDICINE.subject, history: [], said: 'x', pending: null, readsPlan: true },
      () => Promise.resolve(reply({ action: action({ type: 'done' }), reply: text, reply_voice: text, end_call: false })),
    )).end_call;
  assertEquals([await settled('Great, all done.'), await settled('Great. Anything else?')], [true, false]);
  // "das minute baad" and "7 baje kar do": it calls again then
  const later = await turn({ type: 'snooze', minutes: 10 });
  assertEquals([later.out.action?.type, later.out.action?.ok, later.out.changed, later.out.action?.finished], ['remind', true, true, false]);
  assertEquals(later.changes.map((c) => c.fn), ['save_reminder']);
  const p = later.changes[0].args.p as Record<string, unknown>;
  assertEquals([p.title, p.on_date, p.at_time, p.call_lead_min], ['Take medicine', '2026-10-25', '17:25', 0]);
  const moved = await turn({ type: 'move', date: '2026-10-25', time: '19:00' });
  assertEquals([moved.out.action?.type, (moved.changes[0].args.p as Record<string, unknown>).at_time], ['remind', '19:00']);
  assert(moved.out.action?.finished, 'the new time replaces this one');
  // something on their plan, named by its number, is still that thing
  const item = await turn({ type: 'done', item: 1 });
  assertEquals([item.out.action?.block_id, item.out.action?.finished, item.changes[0]?.fn], [S_SUN25, false, 'block_action']);
});

Deno.test('an Urdu reply in English letters is written again for the voice', async () => {
  const { state, day } = setup();
  state.profile.language = 'ur-Latn';
  const asked: string[] = [];
  const turn = (text: string, voice: string) =>
    callTurn(
      { db: fakeCallDb(), state, now: NOW, subject: day.subject, history: [], said: 'x', pending: null, readsPlan: true },
      () => Promise.resolve(reply({ reply: text, reply_voice: voice })),
      (voice, words) =>
        forVoice(voice, words, () => {
          asked.push(words);
          return Promise.resolve({ data: { urdu: 'ٹھیک ہے۔' }, model: 'm', mode: 'plain' });
        }),
    );
  assertEquals((await turn('Theek hai.', 'Theek hai.')).reply, { text: 'Theek hai.', voice: 'ٹھیک ہے۔', language: 'ur-Latn' });
  assertEquals((await turn('Ji.', 'جی۔')).reply.voice, 'جی۔');
  assertEquals((await turn('Okay, done.', 'Okay, done.')).reply, { text: 'Okay, done.', voice: 'Okay, done.', language: 'en' });
  assertEquals(asked, ['Theek hai.']);
  // the other way round, on a phone in English: an English line that would be read out in Urdu
  state.profile.language = 'en';
  const later = 'Hey, no worries. Want to push it a bit later?';
  assertEquals((await turn(later, 'ہیے، کوئی بات نہیں۔ کیا آپ اسے تھوڑا سا بعد میں کرنا چاہیں گے؟')).reply, { text: later, voice: later, language: 'en' });
  assertEquals((await turn('Shukriya, Allah Hafiz!', 'شکریہ، اللہ حافظ!')).reply.voice, 'شکریہ، اللہ حافظ!');
});

Deno.test('asked for the plan, the app gets the day to read out', async () => {
  const { state, day } = setup();
  const db = fakeCallDb();
  assertEquals(await runCallAction(action({ type: 'plan', date: '2026-10-26' }), { db, state, now: NOW, ...day }), { ok: true, changed: false, date: '2026-10-26' });
  assertEquals((await runCallAction(action({ type: 'plan' }), { db, state, now: NOW, ...day })).date, '2026-10-25');
  assertEquals(db.calls, []);
});

Deno.test('a reply that offers something waits for the yes', () => {
  const held = (text: string, type: CallAction['type']) =>
    holdOffer(CallReplySchema.parse({ heard: '', reply: text, reply_voice: '', action: action({ type, date: '2026-10-26', time: '20:45' }), end_call: true }));
  const offer = held('Kal 7 baje gym hai, 8:45 baje free hai, kya 8:45 par kar dein?', 'move');
  assertEquals([offer.action.type, offer.end_call], ['none', false]);
  assertEquals(held('Shall I move it to 8:45 tonight?', 'move').action.type, 'none');
  assertEquals(held('Gym add kar doon?', 'add').action.type, 'none');
  assertEquals(held('5 baje call karun?', 'remind').action.type, 'none');
  assertEquals(held('Kal 7 baje rakh doon?', 'add').action.type, 'none');
  // done and said so: it stays done, even with a question after it
  assertEquals(held('Theek hai, kal shaam 8 baje kar diya.', 'move').action.type, 'move');
  assertEquals(held('Theek hai, das minute baad kar diya. Aur kuch?', 'snooze').action.type, 'snooze');
  assertEquals(held('Theek hai, kal 8 baje kar lete hain.', 'move').action.type, 'move');
  assertEquals(held('Theek hai, 5 baje call karunga. Aur kuch?', 'remind').action.type, 'remind');
  assertEquals(held('Okay, I will call you at 5. Anything else?', 'remind').action.type, 'remind');
});

Deno.test('"aath baje" after offering 6 or 8 pm tomorrow is the 8 pm that was offered', () => {
  const offered = offeredFrom({ run_id: '', summary: '', offered: ['2026-10-26T18:00', '2026-10-26T20:00', 'nonsense', 7] });
  assertEquals(offered, ['2026-10-26T18:00', '2026-10-26T20:00']);
  assertEquals(offeredFrom(null), []);
  assertEquals(offeredFrom({ run_id: 'x' }), []);

  const move = (date: string, time: string) => action({ type: 'move', item: 2, date, time });
  // the model put today, or the morning: the 8 o'clock on offer is tomorrow evening
  assertEquals(matchOffered(move('2026-10-25', '20:00'), offered, 'Theek hai, aath baje kar do'), move('2026-10-26', '20:00'));
  assertEquals(matchOffered(move('2026-10-26', '08:00'), offered, 'aath baje'), move('2026-10-26', '20:00'));
  assertEquals(matchOffered(move('2026-10-26', '06:00'), offered, 'chhe baje kar do'), move('2026-10-26', '18:00'));
  // their own words name the day or the half of the day: they stand
  assertEquals(matchOffered(move('2026-10-26', '08:00'), offered, 'kal subah aath baje kar do'), move('2026-10-26', '08:00'));
  assertEquals(matchOffered(move('2026-10-25', '20:00'), offered, 'aaj aath baje'), move('2026-10-25', '20:00'));
  // nothing offered, no match, two matches, or not a time change: unchanged
  assertEquals(matchOffered(move('2026-10-25', '20:00'), [], 'aath baje'), move('2026-10-25', '20:00'));
  assertEquals(matchOffered(move('2026-10-26', '21:00'), offered, 'nau baje'), move('2026-10-26', '21:00'));
  assertEquals(matchOffered(move('2026-10-26', '08:00'), ['2026-10-26T08:00', '2026-10-27T20:00'], 'aath baje'), move('2026-10-26', '08:00'));
  assertEquals(matchOffered(action({ type: 'snooze', minutes: 10 }), offered, 'das minute').type, 'snooze');
});

Deno.test('the times just offered are in the prompt', () => {
  const { state, block } = setup(true);
  const c = callContext(state, aboutBlock(block), NOW, [], ['2026-10-26T18:00', '2026-10-26T20:00']);
  assertEquals(c.offered, ['tomorrow 18:00', 'tomorrow 20:00']);
  assertStringIncludes(callSystemPrompt(c), 'You just offered: tomorrow 18:00, tomorrow 20:00.');
  assert(!callSystemPrompt({ ...c, offered: [] }).includes('You just offered'));
});

Deno.test('a time they asked for is checked by the app, not judged by the agent', () => {
  const { scope, day } = setup();
  const said = (over: Record<string, unknown>) =>
    CallReplySchema.parse({ heard: '', reply: '8 baje free nahi, 9 baje?', reply_voice: '', action: action({}), end_call: false, ...over });
  // the agent wrongly thought 8 pm was taken: the app tries it
  assertEquals(
    askedMove(said({ asked_date: '2026-10-26', asked_time: '20:00' }), [], 'kal aath baje kar do', scope),
    action({ type: 'move', date: '2026-10-26', time: '20:00' }),
  );
  // a bare "aath baje" after offering 6 or 8 pm tomorrow is the 8 pm offered
  assertEquals(
    askedMove(said({ asked_date: '2026-10-25', asked_time: '8:00' }), ['2026-10-26T18:00', '2026-10-26T20:00'], 'aath baje kar do', scope),
    action({ type: 'move', date: '2026-10-26', time: '20:00' }),
  );
  // about the day it needs the item; a call at a time is not a move
  const eight = { asked_date: '2026-10-26', asked_time: '20:00' };
  assertEquals(askedMove(said(eight), [], 'kal aath baje kar do', day), null);
  assertEquals(askedMove(said({ ...eight, action: action({ item: 2 }) }), [], 'class aath baje kar do', day)?.item, 2);
  assertEquals(askedMove(said(eight), [], 'kal aath baje mujhe phir call karna', scope), null);
  assertEquals(askedMove(said(eight), [], 'yaad dilana kal aath baje', scope), null);
  // nothing asked, or the agent already acted: nothing to check
  assertEquals(askedMove(said({}), [], 'theek hai', scope), null);
  assertEquals(askedMove(said({ asked_date: '2026-10-26', asked_time: null }), [], 'kal', scope), null);
  assertEquals(askedMove(said({ ...eight, action: action({ type: 'move', date: '2026-10-26', time: '20:00' }) }), [], 'x', scope), null);
  // what the model reports is cleaned like the rest of its answer
  assertEquals(said({ asked_date: 'tomorrow', asked_time: '8' }).asked_date, null);
  assertEquals(said({ asked_time: '8:30' }).asked_time, '08:30');
});

Deno.test('an English call gets English examples, a Roman Urdu call Roman Urdu ones', () => {
  const urduWords = /\b(theek hai|kar diya|kar doon|baje|subah|shaam|haan|dekhta|pehla wala|suniye|aur kuch)\b/gi;
  for (const about of ['block', 'day'] as const) {
    const { state, block } = setup();
    const on = about === 'day' ? DAY : aboutBlock(block);
    const english = callSystemPrompt(callContext(state, on, NOW, [], ['2026-10-26T20:00']));
    assertEquals(english.match(urduWords), null);
    assertStringIncludes(english, 'Shall I move it to 8?');
    const urdu = callSystemPrompt(callContext(setup(true).state, on, NOW, [], ['2026-10-26T20:00']));
    assertStringIncludes(urdu, 'Theek hai, session 10 minute baad kar diya');
    assertStringIncludes(urdu, 'subah ya shaam?');
  }
});

Deno.test('nothing is done twice in one call because they said "theek hai"', () => {
  const { block, scope, day } = setup();
  const done = doneFrom({ run_id: '', summary: '', offered: [], done: [`snooze@${block.id}`, 'add@gym@2026-10-26T19:00', 7] });
  assertEquals(done, [`snooze@${block.id}`, 'add@gym@2026-10-26T19:00']);
  assertEquals(doneFrom(null), []);
  const snooze = action({ type: 'snooze', minutes: 10 });
  assertEquals(holdRepeat(snooze, done, 'Theek hai', scope).type, 'none');
  assertEquals(holdRepeat(snooze, done, 'theek hai, kar do', scope).type, 'none');
  assertEquals(holdRepeat({ ...snooze, item: 1 }, done, 'theek hai', day).type, 'none');
  // but more time is more time, and another item is another change
  assertEquals(holdRepeat(snooze, done, 'aur das minute de do', scope).type, 'snooze');
  assertEquals(holdRepeat(snooze, done, 'give me 10 more minutes', scope).type, 'snooze');
  assertEquals(holdRepeat({ ...snooze, item: 2 }, done, 'class bhi', scope).type, 'snooze');
  // the same gym again is held; a different change goes ahead
  const gym = action({ type: 'add', title: 'Gym', date: '2026-10-26', time: '19:00' });
  assertEquals(actionKey(gym, scope), 'add@gym@2026-10-26T19:00');
  assertEquals(holdRepeat(gym, done, 'haan', scope).type, 'none');
  assertEquals(holdRepeat(action({ type: 'move', date: '2026-10-26', time: '20:00' }), done, 'haan', scope).type, 'move');
  assertEquals(holdRepeat(action({ type: 'start' }), [], 'haan', scope).type, 'start');
  const call = action({ type: 'remind', title: 'Medicine', time: '20:00' });
  assertEquals(holdRepeat(call, [actionKey(call, day)!], 'theek hai', day).type, 'none');
});

Deno.test('the voice follows the language of the line', () => {
  assertEquals(languageOf('ٹھیک ہے، کل شام۔'), 'ur-Latn');
  assertEquals(languageOf('Theek hai, kal shaam 8 baje kar diya.'), 'ur-Latn');
  assertEquals(languageOf('Okay, the session is now at 9:06.'), 'en');
});

// ───────────────────────── whole turns, with an agent that says what it is told

function turn(input: Partial<TurnInput> & { said?: string | null }, answers: (Partial<CallReply> | Error)[], romanUrdu = false) {
  const { state, block } = setup(romanUrdu);
  const db = fakeCallDb();
  const notes: (string | undefined)[] = [];
  const ask: Parameters<typeof callTurn>[1] = (_context, _history, _said, note) => {
    notes.push(note);
    const next = answers.shift();
    if (!next) throw new Error('asked too often');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(reply(next));
  };
  const full: TurnInput = { db, state, now: NOW, subject: aboutBlock(block), history: [], said: 'haan', pending: null, readsPlan: true, ...input };
  return { db, notes, run: () => callTurn(full, ask) };
}

Deno.test('a turn: said, done, and remembered', async () => {
  const t = turn({ said: 'das minute baad' }, [{
    heard: 'das minute baad', reply: 'Theek hai, session 10 minute baad kar diya.', reply_voice: 'ٹھیک ہے، سیشن دس منٹ بعد کر دیا۔',
    action: action({ type: 'snooze', minutes: 10 }), end_call: true,
  }], true);
  assertEquals(await t.run(), {
    heard: 'das minute baad',
    reply: { text: 'Theek hai, session 10 minute baad kar diya.', voice: 'ٹھیک ہے، سیشن دس منٹ بعد کر دیا۔', language: 'ur-Latn' },
    action: { type: 'snooze', ok: true, block_id: S_SUN25, minutes: 10, date: null, time: null, finished: false },
    changed: true,
    pending: { run_id: '', summary: '', offered: [], done: [`snooze@${S_SUN25}`] },
    end_call: true,
  });
});

Deno.test('a turn: a word in Urdu letters on a Roman line is written in Roman ones for the screen', async () => {
  const shown = async (text: string, heard = 'haan') => {
    const out = await turn({ said: 'koi aur baat' }, [{ heard, reply: text, reply_voice: 'ٹھیک ہے۔' }], true).run();
    return [out.reply.text, out.heard, out.reply.voice];
  };
  assertEquals(await shown('Theek hai, aaj raat das baje call kar deta hoon, ammi ko phone karne ke لیے.', 'raat دس baje'), [
    'Theek hai, aaj raat das baje call kar deta hoon, ammi ko phone karne ke liye.', 'raat 10 baje', 'ٹھیک ہے۔',
  ]);
  assertEquals((await shown('Ji بالکل, کل shaam ٹھیک rahega?'))[0], 'Ji bilkul, kal shaam theek rahega?');
  // a word it doesn't know, or a line all in Urdu: better as it is than half of it
  for (const text of ['Theek hai, قطب مینار kal.', 'ٹھیک ہے، کل شام پانچ بجے ملتے ہیں۔']) assertEquals((await shown(text))[0], text);
});

Deno.test('a turn: the usual answers need no model, and no free times are looked up for them', async () => {
  const usual = async (said: string, input: Partial<TurnInput> = {}, romanUrdu = false) => {
    const t = turn({ said, ...input }, [], romanUrdu); // asked, the model would throw
    const out = await t.run();
    assert(!t.db.calls.some((c) => c.fn === 'free_slots'), said);
    return { ...out, changes: t.db.changes().map((c) => c.args.p_action ?? c.fn) };
  };
  const later = await usual('10 minutes later');
  assertEquals([later.reply.text, later.reply.language, later.end_call], ['Okay, the session is now 10 minutes later.', 'en', true]);
  assertEquals([later.action?.type, later.action?.ok, later.action?.minutes, later.changed, later.changes], ['snooze', true, 10, true, ['snooze']]);
  assertEquals(later.pending?.done, [`snooze@${S_SUN25}`]);
  const urdu = await usual('دس منٹ بعد', {}, true);
  assertEquals(urdu.reply, { text: 'Theek hai, session 10 minute baad kar diya.', voice: 'ٹھیک ہے، سیشن دس منٹ بعد کر دیا۔', language: 'ur-Latn' });
  assertEquals([urdu.heard, urdu.changes], ['10 minute baad', ['snooze']]);
  const start = await usual("Yes, let's start");
  assertEquals([start.action?.type, start.action?.block_id, start.changed, start.end_call], ['start', S_SUN25, true, true]);
  assertEquals((await usual('not today')).changes, ['skip']);
  const plan = await usual('What is on my plan today?', { subject: DAY });
  assertEquals([plan.action?.type, plan.action?.date, plan.changed, plan.end_call], ['plan', '2026-10-25', false, false]);
  const took = await usual('I took it', { subject: MEDICINE.subject });
  assertEquals([took.action?.type, took.action?.finished, took.changes, took.end_call], ['done', true, [], true]);
  const again = await usual('bees minute baad yaad dilana', { subject: MEDICINE.subject }, true);
  assertEquals([again.action?.type, again.action?.finished, again.changes, again.end_call], ['remind', false, ['save_reminder'], true]);
  // what "yes" means depends on what was asked
  const asked = (text: string): Partial<TurnInput> => ({ history: [{ who: 'agent', text }] });
  const no = await usual('no, thank you', { subject: DAY, ...asked('Would you like to change anything?') });
  assertEquals([no.reply.text, no.action?.type, no.end_call], ['Okay. Bye.', 'none', true]);
});

Deno.test('a turn: what the usual answers can not settle goes to the model as before', async () => {
  // the time is taken: it explains, and now it needs the free times
  const db = fakeCallDb({ clash: true, free: ['2026-10-25T16:30:00Z'] });
  const taken = turn({ db, said: '10 minutes later' }, [{ reply: 'Training is then. Shall I make it half past nine?' }]);
  const out = await taken.run();
  assertEquals([out.reply.text, out.action?.type, out.changed, out.end_call], ['Training is then. Shall I make it half past nine?', 'none', false, false]);
  assertEquals(taken.notes.length, 1);
  assertStringIncludes(taken.notes[0]!, 'your action "snooze" was NOT done');
  assert(db.calls.some((c) => c.fn === 'free_slots'));
  // "start" again after it was started: nothing is done twice, and the model says what fits
  const pending = { run_id: '', summary: '', offered: [], done: [`start@${S_SUN25}`] };
  const twice = turn({ said: 'start', pending }, [{ reply: 'It is running already.' }]);
  assertEquals([(await twice.run()).reply.text, twice.notes.length, twice.db.changes().length], ['It is running already.', 1, 0]);
  // an app from before 2.0 can't read out the plan and says nothing else by itself
  const old = turn({ said: '10 minutes later', readsPlan: false }, [{ reply: 'Okay, ten minutes.', action: action({ type: 'snooze', minutes: 10 }) }]);
  assertEquals([(await old.run()).reply.text, old.notes.length], ['Okay, ten minutes.', 1]);
});

Deno.test('a turn: "that is taken", says the agent, but the app checks and it was free', async () => {
  const t = turn({ said: 'move it to nine' }, [{ reply: 'Nine is taken, how about ten?', asked_date: '2026-10-25', asked_time: '21:00' }]);
  const out = await t.run();
  assertEquals([out.reply.text, out.end_call], ['Done, it is today at 9 PM now. Anything else?', false]);
  assertEquals([out.action?.type, out.action?.time, out.changed], ['move', '21:00', true]);
  assertEquals(t.db.changes().map((c) => c.args.p_action), ['move']);
  const urdu = await turn({ said: 'kal raat saade nau baje' }, [{
    reply: 'Us waqt jagah nahi, das baje chalega?', reply_voice: 'اس وقت جگہ نہیں، دس بجے چلے گا؟', asked_date: '2026-10-26', asked_time: '21:30',
  }], true).run();
  assertEquals(urdu.reply, { text: 'Theek hai, kal raat saade 9 baje kar diya. Aur kuch?', voice: 'ٹھیک ہے، کل رات ساڑھے نو بجے کر دیا۔ اور کچھ؟', language: 'ur-Latn' });
});

Deno.test('a turn: a taken time is explained, and the free ones near it are remembered', async () => {
  const move = { reply: 'Okay, moved.', action: action({ type: 'move', date: '2026-10-26', time: '15:00' }), end_call: true };
  const taken = async (free: string[], input: Partial<TurnInput> = {}, answer: Partial<CallReply> = move, romanUrdu = false) =>
    await turn({ db: fakeCallDb({ clash: true, free }), said: 'move it to three tomorrow', ...input }, [answer], romanUrdu).run();
  const out = await taken(['2026-10-26T08:00:00Z', '2026-10-26T12:30:00Z']);
  assertEquals(out.reply.text, 'Training class is at that time. 1 PM or 5:30 PM is free. Which one?');
  assertEquals([out.action?.type, out.changed, out.end_call], ['none', false, false]);
  assertEquals(out.pending?.offered, ['2026-10-26T13:00', '2026-10-26T17:30']);
  // only one is free, and that one on another day
  assertEquals((await taken(['2026-10-26T19:30:00Z'])).reply.text, 'Training class is at that time. Tuesday at 12:30 AM is free. Is that okay?');
  assertEquals((await taken([])).reply.text, 'Training class is at that time. Which other time?');
  const inUrdu = { ...move, reply: 'Theek hai, kar diya.', reply_voice: 'ٹھیک ہے، کر دیا۔' };
  assertEquals((await taken(['2026-10-26T08:00:00Z', '2026-10-26T12:30:00Z'], { said: 'kal teen baje' }, inUrdu, true)).reply, {
    text: 'Us waqt Training class hai. Dopahar 1 baje ya shaam saade 5 baje khaali hai. Kaun sa rakhein?',
    voice: 'اس وقت Training class ہے۔ دوپہر ایک بجے یا شام ساڑھے پانچ بجے خالی ہے۔ کون سا رکھیں؟',
    language: 'ur-Latn',
  });
  // something new at a taken time; and nobody around them hears what is on their plan
  const add = { reply: 'Okay.', action: action({ type: 'add', title: 'Gym', date: '2026-10-26', time: '15:00' }) };
  const { state } = setup();
  state.profile = { ...state.profile, hide_titles: true };
  assertEquals((await taken(['2026-10-26T12:30:00Z'], { state }, add)).reply.text, 'That time is taken. 5:30 PM is free. Is that okay?');
});

Deno.test('a turn: when explaining fails too, it says sorry and stays on the line', async () => {
  const t = turn({ db: fakeCallDb({ clash: true }), said: 'isay thora aage kar do' }, [
    { reply: 'Theek hai, kar diya.', action: action({ type: 'snooze', minutes: 10 }), end_call: true },
    new HttpError(502, 'ai_failed', 'no'),
  ], true);
  const out = await t.run();
  assertEquals([out.reply.text, out.reply.language], ['Maaf kijiye, yeh nahi ho saka. Koi aur time bataiye?', 'ur-Latn']);
  assertEquals([out.action?.type, out.changed, out.end_call], ['none', false, false]);
});

Deno.test('a turn: the plan is read out by the app, and the call goes on after it', async () => {
  const asked = { reply: 'Sure, here it is.', reply_voice: 'Sure, here it is.', action: action({ type: 'plan', date: '2026-10-26' }), end_call: true };
  const out = await turn({ subject: DAY, said: 'what is on tomorrow' }, [asked]).run();
  assertEquals([out.action?.type, out.action?.date, out.end_call, out.changed], ['plan', '2026-10-26', false, false]);
  // an older app can't: the agent's words have to do
  assertEquals((await turn({ readsPlan: false, said: 'what is on tomorrow' }, [asked]).run()).action?.type, 'none');
});

Deno.test('a turn: no AI is an error for the new app (it has buttons), a goodbye for the old one', async () => {
  const down = () => new HttpError(502, 'ai_failed', 'The call agent could not answer.');
  await assertRejects(() => turn({}, [down()]).run(), HttpError);
  const old = await turn({ readsPlan: false }, [down()]).run();
  assertEquals([old.end_call, old.changed], [true, false]);
  await assertRejects(() => turn({ readsPlan: false }, [new HttpError(503, 'ai_not_configured', 'no key')]).run(), HttpError);
});

Deno.test('a turn: "theek hai" after a change does not do it again', async () => {
  const pending = { run_id: '', summary: '', offered: [], done: [`snooze@${S_SUN25}`] };
  const t = turn({ said: 'theek hai', pending }, [{ reply: 'Okay, bye.', action: action({ type: 'snooze', minutes: 10 }), end_call: true }]);
  const out = await t.run();
  assertEquals([out.action?.type, out.changed, out.end_call], ['none', false, true]);
  assertEquals(out.pending?.done, pending.done);
  assertEquals(t.db.changes(), []);
});

// "Read me tomorrow" or "let's start" may reach the call as a bigger request for the
// assistant: it has to happen, not just be talked about.
async function change(actions: Record<string, unknown>[], db = fakeCallDb()) {
  const { state, day } = setup();
  const answer = JSON.stringify({ reply_language: 'en', reply_text: 'Here it is.', reply_tts: 'Here it is.', actions });
  const real = globalThis.fetch;
  const asked: { model: string; max_completion_tokens: number }[] = [];
  globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
    asked.push(JSON.parse(String(init?.body)));
    return Promise.resolve(Response.json({ model: 'openai/gpt-oss-120b', choices: [{ message: { content: answer } }] }));
  }) as typeof fetch;
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  try {
    return { out: await runCallAction(action({ type: 'change', request: 'as asked' }), { db, state, now: NOW, ...day }), db, asked };
  } finally {
    globalThis.fetch = real;
    Deno.env.delete('LLM_API_KEY');
  }
}

Deno.test('a bigger request that asks for the plan has the plan read out', async () => {
  const { out, db } = await change([{ type: 'show_schedule', summary: 'Tomorrow', start_local: '2026-10-26T00:00' }]);
  assertEquals([out.ok, out.changed, out.as, out.date], [true, false, 'plan', '2026-10-26']);
  assertEquals(db.changes().map((c) => c.fn), ['insert assistant_runs']);
});

Deno.test('a bigger request that starts focus time starts it', async () => {
  const planned = await change([{ type: 'start_now', summary: 'Start', goal_id: G_CLOUD }]);
  assertEquals([planned.out.as, planned.out.block_id, planned.out.changed], ['start', S_SUN25, true]);
  assertEquals(planned.db.changes().at(-1)?.args, { p_id: S_SUN25, p_action: 'start', p: {} });
  const fresh = await change([{ type: 'start_now', summary: 'Start', title: 'Reading', duration_min: 45 }]);
  assertEquals(fresh.db.changes().at(-1), { fn: 'start_focus', args: { p: { minutes: 45, goal_id: null, title: 'Reading' } } });
});

Deno.test('a bigger request is saved at once when it is clear, and explained when it is not', async () => {
  const saved = await change([{ type: 'add_commitment', summary: 'Add gym', title: 'Gym', start_local: '2026-10-26T18:00', duration_min: 60 }]);
  assertEquals([saved.out.ok, saved.out.changed], [true, true]);
  assertEquals(saved.db.changes().at(-1)?.fn, 'assistant_apply');
  assertEquals(saved.asked[0].model, 'openai/gpt-oss-120b');
  const open = await change([{ type: 'add_goal', summary: 'Goal', title: 'Spanish' }]);
  assertEquals([open.out.ok, open.out.changed], [false, false]);
  assertStringIncludes(open.out.problem ?? '', 'By when do you want to finish Spanish?');
});

Deno.test('on a call, a day they did not name and a call for nothing are looked at again before anything is saved', async () => {
  const gym = (date: string) => ({
    heard: 'kal shaam 7 baje gym', asked_date: null, asked_time: null, reply: 'Theek hai, kal shaam 7 baje gym add kar diya.', reply_voice: 'ٹھیک ہے',
    action: action({ type: 'add', title: 'Gym', date, time: '19:00', minutes: 60 }), end_call: false,
  });
  const context = callContext(setup().state, DAY, NOW, []);
  assertStringIncludes(callSystemPrompt(context), 'tomorrow (kal) = Mon 2026-10-26');
  const ask = async (said: string, ...answers: (object | null)[]) => {
    const real = globalThis.fetch;
    const asked: { messages: { content: string }[] }[] = [];
    globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
      asked.push(JSON.parse(String(init?.body)));
      const answer = answers.shift();
      return Promise.resolve(
        answer ? Response.json({ model: 'm', choices: [{ message: { content: JSON.stringify(answer) } }] }) : new Response('{"error":{"message":"no"}}', { status: 400 }),
      );
    }) as typeof fetch;
    Deno.env.set('LLM_API_KEY', 'gsk_test');
    try {
      const { action: a } = await callReply(context, [], said);
      return { date: a.date, title: a.title, asked };
    } finally {
      globalThis.fetch = real;
      Deno.env.delete('LLM_API_KEY');
    }
  };
  const slip = await ask('kal shaam saat baje gym add kar do', gym('2026-10-27'), gym('2026-10-26'));
  assertEquals([slip.asked.length, slip.date], [2, '2026-10-26']);
  assertStringIncludes(slip.asked[1].messages.at(-1)!.content, 'They said "kal", that is Mon 2026-10-26');
  assertEquals((await ask('kal shaam saat baje gym add kar do', gym('2026-10-26'))).asked.length, 1);
  // no second answer: the first one stands, nobody waits on the phone for nothing
  assertEquals((await ask('kal shaam saat baje gym add kar do', gym('2026-10-27'), null, null, null)).date, '2026-10-27');

  // "call me at ten, I have to phone mum": without its title that call would only read out the plan
  const call = (title: string | null) => ({
    heard: 'raat das baje call karna', asked_date: null, asked_time: null, reply: 'Theek hai, raat das baje call karunga.', reply_voice: 'ٹھیک ہے',
    action: action({ type: 'remind', title, time: '22:00' }), end_call: false,
  });
  const mum = await ask('Aur mujhe raat das baje call karna, ammi ko phone karna hai', call(null), call('Ammi ko phone karna'));
  assertEquals([mum.asked.length, mum.title], [2, 'Ammi ko phone karna']);
  for (const said of ['raat das baje call karna', 'raat das baje call karke batana ke kal kya karna hai', 'Call me at ten and tell me my plan']) {
    assertEquals((await ask(said, call(null))).asked.length, 1, said);
  }
  for (const said of ['Call me at ten, I have to take my medicine', 'مجھے رات دس بجے کال کرنا، دوائی لینی ہے']) {
    assertEquals((await ask(said, call(null), call('x'))).asked.length, 2, said);
  }

  // A call at a time without a day is the next time the clock shows it, also when the talk was
  // about tomorrow just before: a call that comes a day late is of no use.
  const at = (date: string, time = '22:00', title: string | null = 'Ammi ko phone karna') => {
    const c = call(title);
    return { ...c, action: { ...c.action, date, time } };
  };
  const [today, tomorrow] = ['2026-10-25', '2026-10-26'];
  for (const said of ['Aur mujhe raat das baje call karna, ammi ko phone karna hai', 'اور مجھے رات دس بجے کال کرنا، امی کو فون کرنا ہے', 'And call me at ten, I have to phone mum']) {
    const late = await ask(said, at(tomorrow), at(today));
    assertEquals([late.asked.length, late.date], [2, today], said);
    assertStringIncludes(late.asked[1].messages.at(-1)!.content, 'the next time the clock shows 22:00: Sun 2026-10-25, not Mon 2026-10-26');
  }
  // that hour is over today: then it is tomorrow
  assertEquals((await ask('Subah 7 baje call karna', at(tomorrow, '07:00'))).asked.length, 1);
  const over = await ask('Subah 7 baje call karna', at(today, '07:00'), at(tomorrow, '07:00'));
  assertEquals([over.asked.length, over.date], [2, tomorrow]);
  // they did name the day, just now or when they were asked for the time
  for (const said of ['Kal raat das baje call karna', 'Raat das baje', 'Call me on Monday at ten', 'mujhe parson nahi, kal das baje phone karna']) {
    assertEquals((await ask(said, at(tomorrow))).asked.length, 1, said);
  }
  // both at once: told together, as there is only one more try
  const both = await ask('Aur mujhe raat das baje call karna, ammi ko phone karna hai', at(tomorrow, '22:00', null), at(today));
  assertEquals([both.asked.length, both.date, both.title], [2, today, 'Ammi ko phone karna']);
  const told = both.asked[1].messages.at(-1)!.content;
  assert(told.includes('Sun 2026-10-25') && told.includes('put it in "title"'), told);
});

Deno.test('no room left for the main model: another one plans the change, and what is saved is said back', async () => {
  const gym = { reply_language: 'en', reply_text: 'Ok.', reply_tts: 'Ok.', actions: [{ type: 'add_commitment', summary: 'Add gym', title: 'Gym', start_local: '2026-10-26T18:00', duration_min: 60 }] };
  const wanted = { action: action({ type: 'change', request: 'Add gym tomorrow at 6 pm' }), reply: 'Setting it up.', reply_voice: 'Setting it up.', end_call: true };
  const talk = async (room: Record<string, boolean>, plan: object = gym, wait = '20', answer: Partial<CallReply> = wanted) => {
    const real = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      asked.push(model.split('-').at(-1)!);
      return Promise.resolve(
        room[model.split('-').at(-1)!]
          ? Response.json({ model, choices: [{ message: { content: JSON.stringify(plan) } }] })
          : new Response('{"error":{"message":"rate limit"}}', { status: 429, headers: { 'retry-after': wait } }),
      );
    }) as typeof fetch;
    Deno.env.set('LLM_API_KEY', 'gsk_test');
    try {
      const t = turn({}, [answer, { reply: 'Gym is in, every Monday at 6. Is that right?', end_call: true }]);
      return { out: await t.run(), notes: t.notes, saved: t.db.changes().some((c) => c.fn === 'assistant_apply'), asked };
    } finally {
      globalThis.fetch = real;
      Deno.env.delete('LLM_API_KEY');
    }
  };
  const main = await talk({ '120b': true });
  assertEquals([main.asked, main.saved, main.notes.length, main.out.reply.text, main.out.end_call], [['120b'], true, 1, 'Setting it up.', true]);
  const other = await talk({ '27b': true });
  assertEquals([other.asked, other.saved, other.out.changed, other.out.end_call], [['120b', '27b'], true, true, false]);
  assertEquals([other.out.reply.text, other.notes.length], ['Saved: Gym, tomorrow at 6 PM. Anything else?', 1]);
  const urdu = await talk({ '27b': true }, gym, '20', { ...wanted, reply: 'Theek hai, kar deta hoon.', reply_voice: 'ٹھیک ہے، کر دیتا ہوں۔' });
  assertEquals([urdu.out.reply.text, urdu.out.reply.voice], ['Save ho gaya: Gym, kal shaam 6 baje. Aur kuch?', 'محفوظ ہو گیا: Gym، کل شام چھ بجے۔ اور کچھ؟']);
  // more than a day and a time: the agent says that itself
  const weekly = { ...gym, actions: [{ ...gym.actions[0], repeat_weekdays: [1] }] };
  const repeated = await talk({ '27b': true }, weekly);
  assertEquals(repeated.out.reply.text, 'Gym is in, every Monday at 6. Is that right?');
  assertStringIncludes(repeated.notes[1]!, 'In their plan now: Gym, added');
  // both are busy: nobody hears that it can't be done, and nobody waits half a minute for it
  const busy = await talk({});
  assertEquals([busy.saved, busy.out.changed, busy.out.end_call, busy.notes.length], [false, false, false, 1]);
  assertStringIncludes(busy.out.reply.text, 'Please say it again in a minute');
  // out of requests for longer: a minute would be a lie
  assertStringIncludes((await talk({}, gym, '900')).out.reply.text, 'Please add it in the app');
});
