import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { isAutoApplicable, resolvePlan } from '../_shared/assistant/resolve.ts';
import { type Plan, PlanSchema } from '../_shared/assistant/schema.ts';
import type { AppState, Reminder } from '../_shared/state.ts';
import { DAILY_CALL } from '../_shared/assistant/planner.ts';
import { C_CLASS, fakeDb, G_AI, G_CASE, G_CLOUD, makeState, NOW, S_MON26, S_SUN25, S_WED28 } from './fixtures.ts';

const plan = (...actions: Record<string, unknown>[]): Plan =>
  PlanSchema.parse({
    reply_language: 'en',
    reply_text: 'ok',
    reply_tts: 'ok',
    actions: actions.map((a) => ({ summary: '', ...a })),
  });

async function resolve(p: Plan, change: (state: AppState) => void = () => {}) {
  const state = makeState();
  change(state);
  return await resolvePlan(p, { state, now: NOW }, fakeDb(state));
}

Deno.test('a free one-off commitment is ok, in UTC, with a friendly note', async () => {
  const [a] = await resolve(plan({ type: 'add_commitment', title: 'Gym', start_local: '2026-10-26T18:00', duration_min: 60 }));
  assertEquals(a.status, 'ok');
  assertEquals(a.starts_at, '2026-10-26T13:00:00.000Z');
  assertEquals(a.ends_at, '2026-10-26T14:00:00.000Z');
  assertEquals(a.local_date, '2026-10-26');
  assertEquals(a.local_start_time, '18:00');
  assertEquals(a.when, 'Mon 26 Oct · 18:00–19:00');
  assertEquals(a.done_label, 'Gym, added Mon 18:00');
  assert(a.note?.startsWith('Free'));
});

Deno.test('a commitment on top of the class is a clash naming the class', async () => {
  const [a] = await resolve(plan({ type: 'add_commitment', title: 'Meeting', start_local: '2026-10-27T14:00' }));
  assertEquals(a.status, 'clash');
  assertEquals(a.clash?.title, 'Training class');
  assertStringIncludes(a.note ?? '', 'Tue 14:00–17:00 is Training class');
});

Deno.test('moving into another session clashes, moving within its own slot does not', async () => {
  const [onTop] = await resolve(plan({ type: 'move_session', session_id: S_MON26, start_local: '2026-10-28T21:00' }));
  assertEquals(onTop.status, 'clash');
  assertEquals(onTop.clash?.id, S_WED28);

  const [later] = await resolve(plan({ type: 'move_session', session_id: S_MON26, start_local: '2026-10-26T20:30' }));
  assertEquals(later.status, 'ok');
  assertEquals(later.duration_min, 90);
  assertEquals(later.when, 'Mon 26 · 20:00 → Mon 26 · 20:30');
});

Deno.test('a cancel in the same request frees its time for an add', async () => {
  const actions = await resolve(plan(
    { type: 'add_commitment', title: 'Gym', start_local: '2026-10-25T18:00', duration_min: 60 },
    { type: 'cancel_session', session_id: S_SUN25 },
  ));
  assertEquals(actions.map((a) => a.status), ['ok', 'ok']);
  assert(isAutoApplicable(actions));
});

Deno.test('two adds at the same time: the second one clashes with the first', async () => {
  const actions = await resolve(plan(
    { type: 'add_commitment', title: 'Gym', start_local: '2026-10-30T18:00' },
    { type: 'add_session', goal_id: G_CASE, start_local: '2026-10-30T18:30' },
  ));
  assertEquals(actions[0].status, 'ok');
  assertEquals(actions[1].status, 'clash');
  assertEquals(actions[1].clash?.title, 'Gym');
  assert(!isAutoApplicable(actions));
});

Deno.test('unknown ids, missing times and past times turn into questions', async () => {
  const [unknown, noTime, past] = await resolve(plan(
    { type: 'move_session', session_id: 'made-up', start_local: '2026-10-29T20:00' },
    { type: 'add_session', goal_id: G_AI },
    { type: 'add_commitment', title: 'Walk', start_local: '2026-10-25T07:00' },
  ));
  assertEquals(unknown.status, 'needs_answer');
  assertEquals(unknown.question, 'Which session should I move?');
  assertEquals(noTime.status, 'needs_answer');
  assertEquals(past.status, 'needs_answer');
  assertEquals(past.options, ['Tomorrow 07:00']);
});

Deno.test('a session added without a length uses the goal rhythm length', async () => {
  const [a] = await resolve(plan({ type: 'add_session', goal_id: G_AI, start_local: '2026-10-30T18:00' }));
  assertEquals(a.status, 'ok');
  assertEquals(a.duration_min, 90);
  assertEquals(a.title, 'Finish AI Agent portfolio project');
});

Deno.test('a weekly commitment checks every occurrence in the next two weeks', async () => {
  const [ok] = await resolve(plan({ type: 'add_commitment', title: 'Gym', start_local: '2026-11-01T19:00', repeat_weekdays: [0] }));
  assertEquals(ok.status, 'ok');
  assertEquals(ok.repeat_weekdays, [0]);
  assertStringIncludes(ok.when ?? '', 'Every Sun · 19:00–20:00');

  const [clash] = await resolve(plan({ type: 'add_commitment', title: 'Gym', start_local: '2026-10-26T14:30', repeat_weekdays: [1, 5] }));
  assertEquals(clash.status, 'clash');
  assertEquals(clash.clash?.title, 'Training class');
});

Deno.test('a rhythm change ignores the sessions it replaces', async () => {
  const [a] = await resolve(plan({ type: 'update_rule', goal_id: G_AI, rule: { weekdays: [2, 4] } }));
  assertEquals(a.status, 'ok');
  assertEquals(a.rule, { weekdays: [2, 4], start_time: '20:00', duration_min: 90 });
  assertStringIncludes(a.note ?? '', 'sessions in the next 2 weeks');

  const [clash] = await resolve(plan({ type: 'update_rule', goal_id: G_AI, rule: { start_time: '15:00' } }));
  assertEquals(clash.status, 'clash');
  assertEquals(clash.clash?.title, 'Training class');
});

Deno.test('one occurrence of a commitment is found by its day', async () => {
  const [one, series, missing] = await resolve(plan(
    { type: 'delete_commitment', commitment_id: C_CLASS, scope: 'one', start_local: '2026-10-29T14:00' },
    { type: 'delete_commitment', commitment_id: C_CLASS, scope: 'series' },
    { type: 'delete_commitment', commitment_id: C_CLASS, scope: 'one', start_local: '2026-10-30T14:00' },
  ));
  assertEquals(one.status, 'ok');
  assert(one.occurrence_id);
  assertEquals(series.status, 'ok');
  assertEquals(series.scope, 'series');
  assertEquals(missing.status, 'invalid');
});

Deno.test('clarify and none pass through', async () => {
  const [ask, info] = await resolve(plan(
    { type: 'clarify', question: 'Which time?', options: ['18:00', '20:00'] },
    { type: 'none' },
  ));
  assertEquals(ask.status, 'needs_answer');
  assertEquals(ask.options, ['18:00', '20:00']);
  assertEquals(info.status, 'info');
  assert(!isAutoApplicable([info]));
});

Deno.test('a question is asked in their language, with Urdu script for the voice', async () => {
  const roman = { ...plan({ type: 'add_commitment', title: 'Gym' }), reply_language: 'ur-Latn' as const };
  const [a] = await resolve(roman);
  assertEquals([a.question, a.question_tts], ['Gym kab rakhna hai?', 'Gym کب رکھنا ہے؟']);
  const [past] = await resolve({ ...plan({ type: 'add_commitment', title: 'Walk', start_local: '2026-10-25T07:00' }), reply_language: 'ur-Latn' });
  assertEquals(past.options, ['Kal 07:00']);
  const [en] = await resolve(plan({ type: 'add_commitment', title: 'Gym' }));
  assertEquals([en.question, en.question_tts], ['When should Gym be?', undefined]);
});

Deno.test('deep work without a goal has a timer and may have its own reminder and call', async () => {
  const [a] = await resolve(plan({ type: 'add_commitment', focus: true, start_local: '2026-10-26T10:00', duration_min: 120, lead_min: 15, call_lead_min: 0 }));
  assertEquals([a.status, a.title, a.focus, a.lead_min, a.call_lead_min], ['ok', 'Deep work', true, 15, 0]);
  assertEquals(a.when, 'Mon 26 Oct · 10:00–12:00 · notification 15 min before · no call');
});

Deno.test('one day of a class moves, the rest stays', async () => {
  const [a] = await resolve(plan({ type: 'move_session', commitment_id: C_CLASS, from_date: '2026-10-26', start_local: '2026-10-26T16:00' }));
  assertEquals([a.status, a.type, a.title, a.duration_min], ['ok', 'move_session', 'Training class', 180]);
  assert(a.session_id);
  assertEquals(a.when, 'Mon 26 · 14:00 → Mon 26 · 16:00');

  const [noClass] = await resolve(plan({ type: 'move_session', commitment_id: C_CLASS, from_date: '2026-10-30', start_local: '2026-10-30T16:00' }));
  assertEquals([noClass.status, noClass.note], ['invalid', 'There is no Training class on Fri 30 Oct.']);
  const [which] = await resolve(plan({ type: 'move_session', commitment_id: C_CLASS, start_local: '2026-10-30T16:00' }));
  assertEquals([which.status, which.question, which.options], ['needs_answer', 'Which Training class should I move?', ['Mon 26 Oct', 'Tue 27 Oct', 'Wed 28 Oct']]);
  const [longer] = await resolve(plan({ type: 'move_session', session_id: S_MON26, start_local: '2026-10-26T19:00', duration_min: 120 }));
  assertEquals([longer.when, longer.ends_at], ['Mon 26 · 20:00 → Mon 26 · 19:00 · 2 h', '2026-10-26T16:00:00.000Z']);
});

Deno.test('"cancel" on a class is one day of it, never the whole series by accident', async () => {
  const [which] = await resolve(plan({ type: 'cancel_session', session_id: C_CLASS }));
  assertEquals([which.status, which.question], ['needs_answer', 'Which Training class should I remove?']);
  const [one] = await resolve(plan({ type: 'cancel_session', commitment_id: C_CLASS, from_date: '2026-10-27' }));
  assertEquals([one.status, one.type, one.scope], ['ok', 'delete_commitment', 'one']);
});

Deno.test('a weekly class gets another time, checked against everything but itself', async () => {
  const [a] = await resolve(plan({ type: 'update_rule', commitment_id: C_CLASS, rule: { start_time: '15:00' } }));
  assertEquals([a.status, a.commitment_id, a.goal_id], ['ok', C_CLASS, undefined]);
  assertEquals(a.rule, { weekdays: [1, 2, 3, 4], start_time: '15:00', duration_min: 180 });
  assertEquals(a.when, 'Every Mon, Tue, Wed, Thu · 15:00 · 3 h');
  assertEquals(a.note, '8 times in the next 2 weeks, all free.');
  const [clash] = await resolve(plan({ type: 'update_rule', commitment_id: C_CLASS, rule: { start_time: '18:00' } }));
  assertEquals([clash.status, clash.clash?.id], ['clash', S_MON26]);

  // something that happens once has no rhythm: it moves
  const [once] = await resolve(plan({ type: 'update_rule', commitment_id: C_CLASS, rule: { start_time: '10:00' } }), (state) => {
    state.commitments[0] = { ...state.commitments[0], weekdays: [], one_off_date: '2026-10-26' };
  });
  assertEquals([once.type, once.status, once.when], ['move_session', 'ok', 'Mon 26 · 14:00 → Mon 26 · 10:00']);
});

Deno.test('a goal by voice: its rhythm is checked, and what is missing is asked with free times', async () => {
  const rule = { weekdays: [1, 3, 5], start_time: '18:00', duration_min: null };
  const [a] = await resolve(plan({ type: 'add_goal', title: 'Learn Python', until_date: '2027-01-15', rule }));
  assertEquals([a.status, a.title, a.deadline, a.start_date], ['ok', 'Learn Python', '2027-01-15', undefined]);
  assertEquals(a.rule, { weekdays: [1, 3, 5], start_time: '18:00', duration_min: 60 });
  assertEquals(a.when, 'Every Mon, Wed, Fri · 18:00 · 1 h · until Fri 15 Jan 2027');
  assertEquals(a.note, '6 sessions in the next 2 weeks, all free.');

  const [clash] = await resolve(plan({ type: 'add_goal', title: 'Learn Python', until_date: '2027-01-15', rule: { ...rule, start_time: '20:30' } }));
  assertEquals([clash.status, clash.clash?.id], ['clash', S_MON26]);

  // Mon, Wed and Sat evenings hold AI sessions until 21:30, Sunday 18:00 the lab
  const [days] = await resolve(plan({ type: 'add_goal', title: 'Spanish', until_date: '2027-03-31' }));
  assertEquals([days.status, days.question], ['needs_answer', 'On which days, and at what time, will you work on Spanish?']);
  assertEquals(days.options, ['Mon, Wed, Fri 19:00', 'Weekdays 19:00', 'Every day 19:00']);
  const [time] = await resolve({ ...plan({ type: 'add_goal', title: 'Spanish', until_date: '2027-03-31', rule: { weekdays: [2, 4] } }), reply_language: 'ur-Latn' });
  assertEquals(time.options, ['Mangal, Jumeraat 20:00', 'Mangal, Jumeraat 19:00', 'Mangal, Jumeraat 21:00']);
  const [when] = await resolve(plan({ type: 'add_goal', title: 'Spanish' }));
  assertEquals(when.question, 'By when do you want to finish Spanish?');
  const [never] = await resolve(plan({ type: 'add_goal', title: 'Exam', until_date: '2026-10-28', rule: { ...rule, weekdays: [6] } }));
  assertEquals(never.status, 'needs_answer');
  const [again] = await resolve(plan({ type: 'add_goal', title: 'cloud data engineering labs', until_date: '2027-01-15', rule }));
  assertEquals([again.status, again.note], ['invalid', 'You already have a goal with that name.']);
});

Deno.test('"call me at 6:30 about my medicine" rings once, at that time', async () => {
  const [a] = await resolve(plan({ type: 'add_reminder', mode: 'call', title: 'Take medicine', start_local: '2026-10-25T18:30' }));
  assertEquals([a.status, a.type, a.about, a.mode, a.local_date, a.local_start_time, a.repeat_weekdays], ['ok', 'add_reminder', 'note', 'call', '2026-10-25', '18:30', []]);
  assertEquals([a.when, a.note, a.done_label], ['Sun 25 Oct · 18:30', 'Call at its time', 'Take medicine, call Sun 18:30']);
  assertEquals([a.lead_min, a.call_lead_min], [0, 0]);
  assert(isAutoApplicable([a]));
  // "and remind me 20 minutes before" on top of it
  const [early] = await resolve(plan({ type: 'add_reminder', mode: 'call', title: 'Take medicine', start_local: '2026-10-25T18:30', lead_min: 20 }));
  assertEquals([early.lead_min, early.call_lead_min, early.note], [20, 0, 'Notification 20 min before, call at its time']);

  const [passed] = await resolve(plan({ type: 'add_reminder', mode: 'call', title: 'Tea', start_local: '2026-10-25T16:00' }));
  assertEquals([passed.status, passed.question, passed.options], ['needs_answer', 'That time has already passed. When should I call you?', ['Tomorrow 16:00']]);
  const [noTime] = await resolve(plan({ type: 'add_reminder', title: 'Tea' }));
  assertEquals(noTime.question, 'When should I remind you?');
  // "now": the next full minute that is still ahead
  const [now] = await resolve(plan({ type: 'add_reminder', mode: 'call', title: 'Tea', start_local: '2026-10-25T17:15' }));
  assertEquals([now.status, now.local_start_time], ['ok', '17:16']);

  const reminder: Reminder = {
    id: '00000000-0000-4000-8000-0000000000d1', title: 'Take medicine', about: 'note', mode: 'call', at_time: '18:30:00', on_date: '2026-10-25',
    weekdays: [], lead_min: 0, call_lead_min: 0, enabled: true, created_by: 'app', created_at: '2026-10-01T00:00:00Z',
  };
  const again = { type: 'add_reminder', mode: 'call', title: 'take medicine', start_local: '2026-10-25T18:30' } as const;
  const [twice] = await resolve(plan(again), (state) => state.reminders.push(reminder));
  assertEquals([twice.status, twice.note], ['invalid', 'You already have that one.']);
  // the same thing with other alerts is something new
  const [other] = await resolve(plan({ ...again, call_lead_min: 5 }), (state) => state.reminders.push(reminder));
  assertEquals([other.status, other.note], ['ok', 'Call 5 min before']);
});

Deno.test('"remind me" is a notification and then a call, before its time', async () => {
  const mum = { type: 'add_reminder', title: 'Call mum', start_local: '2026-10-29T18:00', repeat_weekdays: [4] } as const;
  const [weekly] = await resolve(plan(mum));
  // no times of its own: it follows the usual ones, also when they change later
  assertEquals([weekly.status, weekly.mode, weekly.lead_min, weekly.call_lead_min], ['ok', 'call', undefined, undefined]);
  assertEquals([weekly.when, weekly.note, weekly.done_label], ['Every Thu · 18:00', 'Notification 30 min before, call 15 min before', 'Call mum, reminder every Thu 18:00']);
  const [own] = await resolve(plan({ ...mum, lead_min: 60, call_lead_min: 5 }));
  assertEquals([own.mode, own.lead_min, own.call_lead_min, own.note], ['call', 60, 5, 'Notification 1 h before, call 5 min before']);

  // they want no call: said in words, by a zero, or in Settings
  const [quiet] = await resolve(plan({ ...mum, mode: 'notify' }));
  assertEquals([quiet.mode, quiet.call_lead_min, quiet.note, quiet.done_label], ['notify', undefined, 'Notification 30 min before', 'Call mum, notification every Thu 18:00']);
  const [zero] = await resolve(plan({ ...mum, call_lead_min: 0 }));
  assertEquals([zero.mode, zero.call_lead_min], ['notify', undefined]);
  for (const call_for of ['off', 'focus'] as const) {
    const [off] = await resolve(plan(mum), (state) => (state.profile.call_for = call_for));
    assertEquals([off.mode, off.note], ['call', 'Notification 30 min before']);
  }
  const [never] = await resolve(plan(mum), (state) => Object.assign(state.profile, { default_lead_min: 0, default_call_min: 0 }));
  assertEquals(never.note, 'Notification at its time');

  // it is 17:15: only what is still ahead is promised
  const soon = async (time: string) => (await resolve(plan({ type: 'add_reminder', title: 'Water', start_local: `2026-10-25T${time}` })))[0].note;
  assertEquals(await soon('17:45'), 'Call 15 min before');
  assertEquals(await soon('17:46'), 'Notification 30 min before, call 15 min before');
  assertEquals(await soon('17:25'), 'Call at its time');
});

Deno.test('"call me and tell me my schedule": now, at a time, or every day', async () => {
  for (const over of [{ mode: 'call' }, { mode: 'call', start_local: '2026-10-25T17:15' }, { title: 'Tell me my schedule' }] as const) {
    const [now] = await resolve(plan({ type: 'add_reminder', start_local: null, ...over }));
    assertEquals([now.type, now.status, now.about, now.local_date], ['call_now', 'info', 'schedule', undefined]);
    assert(!isAutoApplicable([now]), 'nothing to save');
  }
  // "call me and tell me tomorrow's schedule"; a day that is over is no plan
  const [tomorrow] = await resolve(plan({ type: 'add_reminder', mode: 'call', start_local: null, from_date: '2026-10-26' }));
  assertEquals([tomorrow.type, tomorrow.local_date], ['call_now', '2026-10-26']);
  const [past] = await resolve(plan({ type: 'add_reminder', mode: 'call', start_local: null, from_date: '2026-10-20' }));
  assertEquals([past.type, past.local_date], ['call_now', undefined]);
  const [once] = await resolve(plan({ type: 'add_reminder', mode: 'call', title: 'My schedule', start_local: '2026-10-25T21:00' }));
  assertEquals([once.type, once.about, once.title, once.note], ['add_reminder', 'schedule', 'My schedule', 'Rings like a call and reads out your day.']);
  assertEquals([once.mode, once.lead_min, once.call_lead_min], ['call', undefined, undefined]);

  const everyDay = [0, 1, 2, 3, 4, 5, 6];
  const [daily] = await resolve(plan({ type: 'add_reminder', mode: 'call', start_local: '2026-10-26T06:30', repeat_weekdays: everyDay }));
  assertEquals([daily.type, daily.status, daily.local_start_time, daily.when], ['daily_call', 'ok', '06:30', 'Every day · 06:30']);
  assertEquals(daily.note, 'Instead of 08:00. It reads out your day.');
  const [same] = await resolve(plan({ type: 'add_reminder', mode: 'call', start_local: '2026-10-26T08:00', repeat_weekdays: everyDay }));
  assertEquals([same.status, same.note], ['invalid', 'You already have a daily call at 08:00.']);
  // only what tells the day is the schedule; a plan of their own is a note
  for (const [title, about] of [['aaj ka schedule', 'schedule'], ['Daily schedule call', 'schedule'], ['Plan the trip', 'note'], ['Send the schedule to Ali', 'note']]) {
    const [r] = await resolve(plan({ type: 'add_reminder', mode: 'call', title, start_local: '2026-10-25T21:00' }));
    assertEquals(r.about, about, title);
  }
});

Deno.test('stopping a reminder or the daily call', async () => {
  const [daily] = await resolve(plan({ type: 'delete_reminder', reminder_id: DAILY_CALL }));
  assertEquals([daily.type, daily.status, daily.local_start_time], ['daily_call', 'ok', undefined]);
  const [off] = await resolve(plan({ type: 'delete_reminder', reminder_id: DAILY_CALL }), (state) => (state.profile.daily_call_at = null));
  assertEquals([off.status, off.note], ['invalid', 'The daily call is already off.']);
  const [which] = await resolve(plan({ type: 'delete_reminder' }));
  assertEquals([which.status, which.options], ['needs_answer', ['The daily call']]);
});

Deno.test('alert times: for everything, one goal, one series or one day', async () => {
  const [all] = await resolve(plan({ type: 'set_alerts', lead_min: 15, call_lead_min: 0 }));
  assertEquals([all.status, all.title, all.when], ['ok', 'Everything', 'notification 15 min before · no call']);
  assertEquals(all.note, '3 things keep their own times.');
  const [calls] = await resolve(plan({ type: 'set_alerts', call_lead_min: 5 }));
  assertEquals([calls.when, calls.note, calls.lead_min], ['call 5 min before', 'For everything on your plan.', undefined]);

  const [goal] = await resolve(plan({ type: 'set_alerts', goal_id: G_CLOUD, lead_min: 60 }));
  assertEquals([goal.goal_id, goal.when, goal.note], [G_CLOUD, 'notification 1 h before', 'Every time.']);
  const [series] = await resolve(plan({ type: 'set_alerts', commitment_id: C_CLASS, call_lead_min: 0 }));
  assertEquals([series.commitment_id, series.session_id, series.when], [C_CLASS, undefined, 'no call']);
  const [day] = await resolve(plan({ type: 'set_alerts', commitment_id: C_CLASS, from_date: '2026-10-26', call_lead_min: 0 }));
  assertEquals([day.commitment_id, day.when, day.note], [undefined, 'Mon 26 · 14:00 · no call', 'Only this one.']);
  assert(day.session_id);

  // calls switched off as a whole stay off: say so instead of promising one
  const [quiet] = await resolve(plan({ type: 'set_alerts', commitment_id: C_CLASS, call_lead_min: 10 }), (state) => (state.profile.call_for = 'focus'));
  assertStringIncludes(quiet.note ?? '', 'for focus sessions only in Settings');
  const [ask] = await resolve(plan({ type: 'set_alerts', goal_id: G_CLOUD }));
  assertEquals([ask.status, ask.options], ['needs_answer', ['Notify me 30 min before', 'Call me 15 min before', 'No calls']]);
  const [unknown] = await resolve(plan({ type: 'set_alerts', session_id: 'made-up', lead_min: 5 }));
  assertEquals(unknown.status, 'needs_answer');
});

Deno.test('showing the plan and starting now save nothing', async () => {
  const [day, week, far] = await resolve(plan(
    { type: 'show_schedule', start_local: '2026-10-26T00:00' },
    { type: 'show_schedule', start_local: '2026-10-25T00:00', until_date: '2026-10-31' },
    { type: 'show_schedule', start_local: '2026-12-01T00:00' },
  ));
  assertEquals([day.status, day.local_date, day.until_date, day.when], ['info', '2026-10-26', undefined, 'Mon 26 Oct']);
  assertEquals([week.local_date, week.until_date, week.when], ['2026-10-25', '2026-10-31', 'Sun 25 Oct – Sat 31 Oct']);
  assertEquals(far.status, 'invalid');

  // today's planned session of that goal starts, rather than a second one
  const [lab] = await resolve(plan({ type: 'start_now', goal_id: G_CLOUD }));
  assertEquals([lab.status, lab.session_id, lab.goal_id], ['info', S_SUN25, G_CLOUD]);
  const [ai] = await resolve(plan({ type: 'start_now', session_id: S_MON26, duration_min: 45 }));
  assertEquals([ai.session_id, ai.goal_id, ai.duration_min], [undefined, G_AI, 45]);
  const [free] = await resolve(plan({ type: 'start_now' }));
  assertEquals([free.status, free.when, free.title], ['info', 'Now', undefined]);
});
