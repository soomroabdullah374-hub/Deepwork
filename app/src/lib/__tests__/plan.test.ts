import { describe, expect, it } from '@jest/globals';
import { alertTimes, callForDay, heard, PHONE_WORDS, planPhone, type PhoneAlarm, type PhoneOptions, reminderTimes, willRing } from '../plan';
import { localDate, localTime, localToUtc } from '../time';
import type { AppState, Block } from '../types';
import { block, commitment, makeState, NOW, reminder, TZ } from './fixtures';

const OPTIONS: PhoneOptions = { h24: false, ringOnSilent: false, callTwice: true };
const plan = (state: AppState, now = NOW, options = OPTIONS) => planPhone(state, now, options);
const utc = (local: string) => localToUtc(local, TZ).getTime();
/** "2026-10-25 17:50" in Karachi */
const when = (a: { at: number }) => `${localDate(a.at, TZ)} ${localTime(a.at, TZ)}`;
const about = (alarms: PhoneAlarm[], blockId: string) => alarms.filter((a) => a.block_id === blockId);
const only = (state: AppState, blocks: Block[]) => ({ ...state, blocks });
const kinds = (alarms: PhoneAlarm[]) => alarms.map((a) => `${a.kind} ${when(a).slice(5)}`);
const before = (...called: string[]) => ({ called: new Set(called), finished: new Set<string>() });

describe('what the phone does by itself: sessions and commitments', () => {
  it('reminds, calls, and says when it is time, for a session', () => {
    const alarms = about(plan(makeState()).alarms, 's_sun25');
    expect(kinds(alarms)).toEqual(['lead 10-25 17:50', 'call 10-25 17:55', 'call 10-25 18:00', 'start 10-25 18:00', 'missed 10-25 18:30']);
    const [lead, call, , start, missed] = alarms;
    expect(lead).toMatchObject({ mode: 'notify', strong: true, url: 'deepwork://item/s_sun25', starts_at: utc('2026-10-25T18:00'), title: 'Cloud Data Engineering labs in {in}' });
    expect(lead.body).toContain('6:00–7:00 PM');
    expect(lead.buttons.map((b) => b.id)).toEqual(['ok', 'snooze', 'skip']);
    expect(call).toMatchObject({ mode: 'call', strong: true, unless_answered: false, body: '6:00 PM, in {in}' });
    expect(start.buttons.map((b) => b.id)).toEqual(['start', 'snooze', 'skip']);
    expect(start.buttons[0].url).toBe('deepwork://focus/s_sun25?start=1');
    expect(missed.url).toBe('deepwork://move/s_sun25');
    // answering one answers them all
    expect(new Set(alarms.map((a) => a.group)).size).toBe(1);
  });

  it('does the same for a class or any other commitment, at the usual times', () => {
    const alarms = about(plan(makeState()).alarms, 'c_mon26');
    // a notification 30 minutes before, a call 15 minutes before
    expect(kinds(alarms)).toEqual(['lead 10-26 13:30', 'call 10-26 13:45', 'call 10-26 14:00', 'start 10-26 14:00']);
    expect(alarms[0]).toMatchObject({ title: 'Training class in {in}', url: 'deepwork://item/c_mon26' });
    expect(alarms[0].buttons.map((b) => b.id)).toEqual(['ok', 'again']);
    expect(alarms[1]).toMatchObject({ mode: 'call', title: 'Training class' });
  });

  it('needs no goal for that: a schedule on its own reminds and calls', () => {
    const state = makeState({ goals: [], commitments: [], reminders: [], blocks: [block('gym', 'commitment', 'Gym', '2026-10-26T18:00', '2026-10-26T19:00')] });
    expect(kinds(about(plan(state).alarms, 'gym'))).toEqual(['lead 10-26 17:30', 'call 10-26 17:45', 'call 10-26 18:00', 'start 10-26 18:00']);
  });

  it('calls at the start when no call has rung by then: added or moved late, or the phone was off', () => {
    const soon = block('soon', 'commitment', 'Dinner', '2026-10-25T17:25', '2026-10-25T18:00'); // it is 17:15
    const alarms = about(plan(only(makeState(), [soon])).alarms, 'soon');
    expect(kinds(alarms)).toEqual(['call 10-25 17:25', 'start 10-25 17:25']);
    expect(alarms[0]).toMatchObject({ mode: 'call', about: 'block', strong: true, unless_called: true, title: 'Dinner', body: "It's time, 5:25–6:00 PM" });
    // the earlier one stops at the start, where this one takes over
    const [, before, at] = about(plan(makeState()).alarms, 'c_mon26');
    expect(before.unless_called).toBeUndefined();
    expect(when({ at: before.until })).toBe('2026-10-26 14:00');
    expect(at.unless_called).toBe(true);
    expect(when({ at: at.until })).toBe('2026-10-26 14:30');
  });

  it('has other words for a reminder or call that comes after the start', () => {
    // called again after five minutes, or "In 10 min" pressed late: "in 1 min" would be wrong by then
    const [lead, call] = about(plan(makeState()).alarms, 'c_mon26');
    expect(lead).toMatchObject({ title: 'Training class in {in}', title_now: "It's time: Training class" });
    expect(call).toMatchObject({ body: '2:00 PM, in {in}', body_now: "It's time, 2:00–5:00 PM" });
    const state = makeState({ reminders: [reminder('r1', 'Take medicine', '18:00', { on_date: '2026-10-25', weekdays: [] })] });
    const [note, ring] = plan(state).alarms.filter((a) => a.reminder_id === 'r1');
    expect(note).toMatchObject({ title: 'Take medicine in {in}', title_now: "It's time: Take medicine", body: 'At 6:00 PM.', body_now: 'You asked to be reminded at 6:00 PM.' });
    expect(ring).toMatchObject({ mode: 'call', body: '6:00 PM, in {in}', body_now: 'You asked to be reminded at 6:00 PM.' });
  });

  it('tells the screens which calls really come', () => {
    const { alarms } = plan(makeState());
    const calls = (called: string[]) => about(willRing(alarms, before(...called)), 'c_mon26').filter((a) => a.mode === 'call').map((a) => when(a).slice(11));
    // the one at the start is only for when the first did not ring
    expect(calls([])).toEqual(['13:45']);
    const later = plan(makeState(), new Date(utc('2026-10-26T13:50'))).alarms;
    const mine = about(later, 'c_mon26');
    expect(kinds(willRing(mine, before()))).toEqual(['call 10-26 14:00', 'start 10-26 14:00']);
    expect(kinds(willRing(mine, before(mine[0].group)))).toEqual(['start 10-26 14:00']);
  });

  it('knows from the phone which calls have rung', () => {
    const state = makeState({ reminders: [reminder('r1', 'Call Ammi', '18:45')] });
    const calls = plan(state).alarms.filter((a) => a.mode === 'call' && a.kind !== 'daily_call');
    expect(calls.length).toBeGreaterThan(4);
    for (const a of calls) {
      expect([...heard([{ id: a.id, what: 'rang' }]).called]).toEqual([a.group]);
      expect([...heard([{ id: `${a.id}#2-1`, what: 'rang' }]).called]).toEqual([a.group]); // the second ring
      expect([...heard([{ id: a.id, what: 'busy' }, { id: a.id.replace('call:', 'lead:'), what: 'rang' }]).called]).toEqual([]);
    }
  });

  it('knows which of your own reminders you are done with: nothing more comes about that one', () => {
    const state = makeState({ blocks: [], reminders: [reminder('r1', 'Call Ammi', '18:45', { on_date: null, weekdays: [0, 1, 2, 3, 4, 5, 6] })] });
    const mine = plan(state).alarms.filter((a) => a.reminder_id === 'r1');
    const today = mine.filter((a) => a.group === mine[0].group);
    expect(today.map((a) => a.id.split(':')[0])).toEqual(['lead', 'call', 'call', 'start']);
    for (const a of today) {
      const log = heard([{ id: a.id, what: 'shown' }, { id: a.id, what: 'pressed', note: 'done' }]);
      expect([...log.finished]).toEqual([a.group]);
      expect(willRing(mine, log).some((x) => x.group === a.group)).toBe(false);
      expect(kinds(willRing(mine, log)).slice(0, 3)).toEqual(['custom 10-26 18:15', 'custom_call 10-26 18:30', 'custom 10-26 18:45']);
    }
    // "OK" is not "Done", and a session that is done is off the plan anyway
    expect(heard([{ id: today[0].id, what: 'pressed', note: 'ok' }, { id: 'start:b1@5', what: 'pressed', note: 'done' }]).finished.size).toBe(0);
  });

  it('takes the times of this one first, then of its goal or series, then the usual ones', () => {
    const state = makeState();
    const cloud = state.goals.find((g) => g.id === 'g_cloud')!;
    const b = state.blocks.find((x) => x.id === 's_sun25')!;
    expect(alertTimes(state, b)).toEqual({ lead: 10, call: 5 });
    cloud.rule!.lead_min = null;
    cloud.rule!.call_lead_min = null;
    expect(alertTimes(state, b)).toEqual({ lead: 30, call: 15 });
    b.lead_min = 15;
    b.call_lead_min = 0;
    expect(alertTimes(state, b)).toEqual({ lead: 15, call: 0 });
    const c = state.blocks.find((x) => x.id === 'c_mon26')!;
    state.commitments[0].call_lead_min = 20;
    expect(alertTimes(state, c)).toEqual({ lead: 30, call: 20 });
    // a session of a commitment (deep work without a goal) follows its commitment
    expect(alertTimes(state, { ...c, kind: 'session' })).toEqual({ lead: 30, call: 20 });
  });

  it('leaves out what is switched off: 0 minutes, calls only for sessions, no calls', () => {
    const state = makeState();
    const ids = (s: AppState) => willRing(plan(s).alarms, before()).filter((a) => a.kind === 'call').map((a) => a.block_id);
    expect(ids(state)).toEqual(['s_sun25', 'c_mon26', 's_mon26']);
    state.profile.call_for = 'focus';
    expect(ids(state)).toEqual(['s_sun25', 's_mon26']);
    state.profile.call_for = 'off';
    expect(ids(state)).toEqual([]);
    state.blocks.find((x) => x.id === 's_sun25')!.lead_min = 0;
    expect(kinds(about(plan(state).alarms, 's_sun25'))).toEqual(['start 10-25 18:00', 'missed 10-25 18:30']);
  });

  it('calls every time, or only after a missed reminder when that was chosen', () => {
    const state = makeState();
    const flags = () => about(plan(state).alarms, 's_sun25').filter((a) => a.kind === 'call').map((a) => a.unless_answered);
    expect(flags()).toEqual([false, false]);
    state.profile.call_mode = 'missed';
    expect(flags()).toEqual([true, true]);
  });

  it('skips what is over, and keeps to the next two weeks', () => {
    const state = only(makeState(), [
      block('far', 'session', 'Far away', '2026-11-09T18:00', '2026-11-09T19:00'),
      block('soon', 'session', 'Soon', '2026-10-25T17:20', '2026-10-25T17:50'),
      ...(['done', 'skipped', 'cancelled'] as const).map((status) => block(status, 'session', status, '2026-10-26T10:00', '2026-10-26T11:00', { status })),
    ]);
    const { alarms } = plan(state);
    expect(kinds(about(alarms, 'soon'))).toEqual(['call 10-25 17:20', 'start 10-25 17:20', 'missed 10-25 17:50']);
    expect(new Set(alarms.map((a) => a.block_id).filter(Boolean))).toEqual(new Set(['soon']));
    expect(alarms.every((a) => a.at > NOW.getTime())).toBe(true);
    expect(alarms.map((a) => a.at)).toEqual([...alarms.map((a) => a.at)].sort((x, y) => x - y));
  });

  it('asks how it went when a running session reaches its end, and nothing else about it', () => {
    const running = block('run', 'session', 'Cloud labs', '2026-10-25T17:00', '2026-10-25T18:00', { status: 'in_progress', started_at: new Date(utc('2026-10-25T17:00')).toISOString() });
    const { alarms, groups } = plan(only(makeState(), [running]));
    const mine = about(alarms, 'run');
    expect(kinds(mine)).toEqual(['end 10-25 18:00']);
    expect(mine[0].buttons.map((b) => b.id)).toEqual(['done', 'extend']);
    expect(mine[0].url).toBe('deepwork://focus/run?finish=1');
    // the reminders from before it started go away
    expect(groups.filter((g) => g.startsWith('run@'))).toEqual([mine[0].group]);
  });

  it('waits with the end while the session is on a break, and asks once about a long one', () => {
    const running = block('run', 'session', 'Cloud labs', '2026-10-25T17:00', '2026-10-25T17:20', { status: 'in_progress', started_at: new Date(utc('2026-10-25T17:00')).toISOString() });
    const { alarms } = planPhone(only(makeState(), [running]), NOW, { h24: false, ringOnSilent: false, callTwice: true, paused: { block_id: 'run', since: utc('2026-10-25T17:10') } });
    const mine = about(alarms, 'run');
    expect(kinds(mine)).toEqual(['paused 10-25 17:25']);
    expect(mine[0]).toMatchObject({ title: 'Still on a break? Cloud labs', body: 'Paused since 5:10 PM. The time left is waiting for you.', url: 'deepwork://focus/run' });
    expect(mine[0].buttons.map((b) => [b.id, b.url])).toEqual([['go', 'deepwork://focus/run?go=1'], ['done', undefined]]);
  });

  it('gives a moved session new alarms', () => {
    const state = makeState();
    const before = about(plan(state).alarms, 's_sun25');
    const b = state.blocks.find((x) => x.id === 's_sun25')!;
    b.starts_at = new Date(utc('2026-10-25T18:10')).toISOString();
    b.ends_at = new Date(utc('2026-10-25T19:10')).toISOString();
    b.status = 'snoozed';
    const after = about(plan(state).alarms, 's_sun25');
    expect(after).toHaveLength(5);
    expect(after.some((a) => before.some((x) => x.id === a.id || x.group === a.group))).toBe(false);
  });

  it('keeps the note of a session you missed until you deal with it, and drops the others', () => {
    const { groups } = plan(makeState());
    // yesterday's missed one, and everything to come
    expect(groups.some((g) => g.startsWith('s_sat24@'))).toBe(true);
    expect(groups.some((g) => g.startsWith('s_sun25@'))).toBe(true);
    expect(groups.some((g) => g.startsWith('done1@') || g.startsWith('s_wed21@'))).toBe(false);
    // a commitment that is over needs no note
    const over = only(makeState(), [block('c0', 'commitment', 'Class', '2026-10-25T14:00', '2026-10-25T17:00')]);
    expect(plan(over).groups.some((g) => g.startsWith('c0@'))).toBe(false);
    const now = only(makeState(), [block('c0', 'commitment', 'Class', '2026-10-25T17:00', '2026-10-25T18:00')]);
    expect(plan(now).groups.some((g) => g.startsWith('c0@'))).toBe(true);
  });

  it('holds a follow-up back until quiet hours are over, but never a planned reminder or call', () => {
    const late = block('late', 'session', 'Night study', '2026-10-25T23:30', '2026-10-26T00:30');
    const alarms = about(plan(only(makeState(), [late])).alarms, 'late');
    expect(kinds(alarms)).toEqual(['lead 10-25 23:00', 'call 10-25 23:15', 'call 10-25 23:30', 'start 10-25 23:30', 'missed 10-26 07:00']);
  });

  it('follows up on a short session at its end', () => {
    const short = block('short', 'session', 'Quran', '2026-10-25T18:00', '2026-10-25T18:15');
    expect(kinds(about(plan(only(makeState(), [short])).alarms, 'short')).at(-1)).toBe('missed 10-25 18:15');
  });
});

describe('what the phone does by itself: your own reminders', () => {
  const mine = (state: AppState, id: string, now = NOW) => plan(state, now).alarms.filter((a) => a.reminder_id === id);

  it('sends a notification 30 minutes before, calls 15 minutes before, and says when it is time', () => {
    const state = makeState({ goals: [], commitments: [], blocks: [], reminders: [reminder('r1', 'Call Ammi', '18:45', { on_date: '2026-10-25', weekdays: [] })] });
    const alarms = mine(state, 'r1');
    expect(kinds(alarms)).toEqual(['custom 10-25 18:15', 'custom_call 10-25 18:30', 'custom_call 10-25 18:45', 'custom 10-25 18:45']);
    const [lead, call, late, time] = alarms;
    expect(lead).toMatchObject({ mode: 'notify', strong: true, title: 'Call Ammi in {in}', body: 'At 6:45 PM.', starts_at: utc('2026-10-25T18:45') });
    expect(lead.buttons.map((b) => b.id)).toEqual(['ok', 'again', 'done']);
    expect(call).toMatchObject({ mode: 'call', strong: true, unless_answered: false, about: 'note', title: 'Call Ammi', body: '6:45 PM, in {in}' });
    expect(time).toMatchObject({ mode: 'notify', strong: true, title: "It's time: Call Ammi", body: 'You asked to be reminded at 6:45 PM.' });
    expect(time.buttons.map((b) => b.id)).toEqual(['done', 'again']);
    // only when the call before it did not ring
    expect(late).toMatchObject({ mode: 'call', unless_called: true, about: 'note', title: 'Call Ammi', body: 'You asked to be reminded at 6:45 PM.' });
    expect(new Set(alarms.map((a) => a.group)).size).toBe(1);
    // over: nothing more, but its note stays for the day
    const later = plan(state, new Date(utc('2026-10-25T19:00')));
    expect(later.alarms.filter((a) => a.reminder_id === 'r1')).toEqual([]);
    expect(later.groups).toContain(lead.group);
    expect(plan(state, new Date(utc('2026-10-27T19:00'))).groups).not.toContain(lead.group);
  });

  it('calls at its time when it was set too late for a call before', () => {
    const state = makeState({ reminders: [reminder('r1', 'Turn off the stove', '17:25', { on_date: '2026-10-25', weekdays: [] })] });
    expect(kinds(willRing(mine(state, 'r1'), before()))).toEqual(['custom_call 10-25 17:25', 'custom 10-25 17:25']);
  });

  it('has times of its own when you chose them', () => {
    const { profile } = makeState();
    const times = (over: Parameters<typeof reminder>[3], p = profile) => reminderTimes(reminder('r', 'x', '18:00', over), p);
    expect(times({})).toEqual({ lead: 30, call: 15 });
    expect(times({ lead_min: 60, call_lead_min: 5 })).toEqual({ lead: 60, call: 5 });
    // "call me at 5": right then, and nothing before
    expect(times({ lead_min: 0, call_lead_min: 0 })).toEqual({ lead: 0, call: 0 });
    expect(times({ mode: 'notify' })).toEqual({ lead: 30, call: null });
    // your plan is told at its time
    expect(times({ about: 'schedule' })).toEqual({ lead: 0, call: 0 });
    expect(times({ about: 'schedule', mode: 'notify' })).toEqual({ lead: 0, call: null });
    // no usual calls: only where you asked for one
    for (const none of [{ ...profile, call_for: 'off' as const }, { ...profile, call_for: 'focus' as const }, { ...profile, default_call_min: 0 }]) {
      expect(times({}, none)).toEqual({ lead: 30, call: null });
      expect(times({ call_lead_min: 15 }, none)).toEqual({ lead: 30, call: 15 });
      expect(times({ about: 'schedule' }, none)).toEqual({ lead: 0, call: 0 });
    }

    const at = makeState({ reminders: [reminder('r', 'Doctor', '18:45', { on_date: '2026-10-25', weekdays: [], lead_min: 0, call_lead_min: 0 })] });
    const [call, note] = mine(at, 'r');
    expect(kinds([call, note])).toEqual(['custom_call 10-25 18:45', 'custom 10-25 18:45']);
    expect(call.unless_called).toBeUndefined();
    expect(mine(at, 'r')).toHaveLength(2);
  });

  it('gives a reminder that was put off to a later time new alarms', () => {
    const r = reminder('r', 'Doctor', '18:45', { on_date: '2026-10-25', weekdays: [] });
    const state = makeState({ reminders: [r] });
    const before = mine(state, 'r');
    r.at_time = '20:45:00';
    expect(mine(state, 'r').some((a) => before.some((x) => x.id === a.id || x.group === a.group))).toBe(false);
  });

  it('repeats on its days, and stops when switched off', () => {
    const r = reminder('r2', 'Take medicine', '09:00', { mode: 'notify', lead_min: 0, weekdays: [1, 5] });
    const state = makeState({ reminders: [r] });
    expect(kinds(mine(state, 'r2'))).toEqual(['custom 10-26 09:00', 'custom 10-30 09:00', 'custom 11-02 09:00', 'custom 11-06 09:00']);
    expect(mine(state, 'r2')[0]).toMatchObject({ mode: 'notify', title: "It's time: Take medicine" });
    r.enabled = false;
    expect(mine(state, 'r2')).toEqual([]);
  });

  it('can tell the schedule: the rest of today, or tomorrow when today is over', () => {
    const state = makeState({
      reminders: [reminder('noon', 'My day', '17:30', { about: 'schedule', mode: 'notify' }), reminder('night', 'My day', '22:00', { about: 'schedule' })],
    });
    const [first] = mine(state, 'noon');
    expect(when(first)).toBe('2026-10-25 17:30');
    expect(first.body).toBe('6:00 PM  Cloud Data Engineering labs');
    const [night] = mine(state, 'night');
    expect(night).toMatchObject({ mode: 'call', about: 'day', date: '2026-10-26' });
    expect(when(night)).toBe('2026-10-25 22:00');
    expect(night.body).toBe('2 things tomorrow, first at 2:00 PM');
  });
});

describe('what the phone does by itself: the day', () => {
  it('calls every morning with something on the calendar to tell the day', () => {
    const daily = plan(makeState()).alarms.filter((a) => a.kind === 'daily_call');
    expect(kinds(daily)).toEqual(['daily_call 10-26 08:00']);
    expect(daily[0]).toMatchObject({ mode: 'call', strong: true, unless_answered: false, about: 'day', date: '2026-10-26', title: 'Your plan for today', body: '2 things today, first at 2:00 PM' });
    const off = makeState();
    off.profile.daily_call_at = null;
    expect(plan(off).alarms.some((a) => a.kind === 'daily_call')).toBe(false);
  });

  it('calls when you ask for it, and tells the day you asked about', () => {
    const state = makeState();
    const call = callForDay(state, NOW, false);
    expect(call).toMatchObject({
      id: `now-${NOW.getTime()}`, kind: 'daily_call', mode: 'call', at: NOW.getTime(), until: NOW.getTime() + 10 * 60_000, about: 'day', date: '2026-10-25', group: '',
      title: 'Your plan for today', body: '1 thing today, first at 6:00 PM',
    });
    expect(callForDay(state, NOW, false, '2026-10-26')).toMatchObject({ date: '2026-10-26', title: 'Your plan for tomorrow', body: '2 things tomorrow, first at 2:00 PM' });
    // nothing left today, late in the day: tomorrow is worth telling
    expect(callForDay(state, new Date(utc('2026-10-25T22:00')), false)).toMatchObject({ date: '2026-10-26', title: 'Your plan for tomorrow' });
    // any other day by its date
    state.blocks.push(block('dentist', 'commitment', 'Dentist', '2026-10-29T10:00', '2026-10-29T11:00'));
    expect(callForDay(state, NOW, false, '2026-10-29')).toMatchObject({ date: '2026-10-29', title: 'Your plan for Thu 29 Oct', body: '1 thing on Thu 29 Oct, first at 10:00 AM' });
    expect(callForDay(state, NOW, false, '2026-10-30')).toMatchObject({ title: 'Your plan for Fri 30 Oct', body: 'Nothing planned for Fri 30 Oct.' });
    state.profile.language = 'ur-Latn';
    expect(callForDay(state, NOW, false)).toMatchObject({ title: 'Aaj ka plan', body: 'Aaj 1 kaam, pehla 6:00 PM par' });
    expect(callForDay(state, NOW, false, '2026-10-29')).toMatchObject({ title: 'Thu 29 Oct ka plan', body: 'Thu 29 Oct ko 1 kaam, pehla 10:00 AM par' });
  });

  it('tells your own reminders with the day', () => {
    const state = makeState({ goals: [], blocks: [], reminders: [reminder('r1', 'Take medicine', '09:00', { weekdays: [1] })] });
    const { alarms } = plan(state);
    const daily = alarms.filter((a) => a.kind === 'daily_call');
    expect(kinds(daily)).toEqual(['daily_call 10-26 08:00', 'daily_call 11-02 08:00']);
    expect(daily[0].body).toBe('1 thing today, first at 9:00 AM');
    expect(alarms.find((a) => a.kind === 'briefing')!.body).toBe('9:00 AM  Take medicine');
    expect(alarms.find((a) => a.kind === 'evening')!.body).toBe('Tomorrow: 9:00 AM Take medicine');
    // and in order with what is on the calendar
    const both = makeState({ reminders: [reminder('r1', 'Call Ammi', '18:30', { weekdays: [1] })] });
    expect(plan(both).alarms.find((a) => a.kind === 'briefing')!.body).toBe('2:00 PM  Training class\n6:30 PM  Call Ammi\n8:00 PM  Finish AI Agent portfolio project');
  });

  it('writes the day in the morning note', () => {
    const notes = plan(makeState()).alarms.filter((a) => a.kind === 'briefing');
    expect(kinds(notes)).toEqual(['briefing 10-26 07:30']);
    expect(notes[0]).toMatchObject({ mode: 'notify', quiet: true, title: 'Good morning, Abdullah' });
    expect(notes[0].body).toBe('2:00 PM  Training class\n8:00 PM  Finish AI Agent portfolio project');
  });

  it('looks back and ahead in the evening', () => {
    const evenings = plan(makeState()).alarms.filter((a) => a.kind === 'evening');
    expect(kinds(evenings)).toEqual(['evening 10-25 21:30', 'evening 10-26 21:30']);
    expect(evenings[0].title).toBe('1 of 2 sessions done today');
    expect(evenings[0].body).toBe('1 h of deep work.\nTomorrow: 2:00 PM Training class, 8:00 PM Finish AI Agent portfolio project');
    expect(evenings[1].body).toContain('Nothing planned for tomorrow');
  });

  it('warns before a deadline: a week, three days, one day, and on the day', () => {
    const state = makeState();
    state.goals[0].deadline = '2026-11-02';
    const notes = plan(state).alarms.filter((a) => a.kind === 'deadline');
    expect(kinds(notes)).toEqual(['deadline 10-26 09:00', 'deadline 10-30 09:00', 'deadline 11-01 09:00', 'deadline 11-02 09:00']);
    expect(notes.map((n) => n.title)).toEqual([
      'Finish AI Agent portfolio project is due in 7 days',
      'Finish AI Agent portfolio project is due in 3 days',
      'Finish AI Agent portfolio project is due tomorrow',
      'Finish AI Agent portfolio project is due today',
    ]);
    expect(notes[0].body).toContain('2 of 5 steps done');
    state.goals[0].status = 'done';
    expect(plan(state).alarms.some((a) => a.kind === 'deadline')).toBe(false);
  });

  it('keeps the note about a late session that the night sync already counts as missed', () => {
    const state = makeState();
    // 22:45 to 23:45 with quiet hours from 23:00: the note waits for the morning
    state.blocks.push({ ...block('late', 'session', 'AI Engineering', '2026-10-25T22:45', '2026-10-25T23:45', { goal_id: 'g_ai' }), status: 'missed' });
    const night = planPhone(state, localToUtc('2026-10-26T04:00', TZ), OPTIONS);
    const note = night.alarms.find((a) => a.kind === 'missed' && a.block_id === 'late');
    expect(note && localTime(note.at, TZ)).toBe('07:00');
    expect(night.alarms.filter((a) => a.block_id === 'late')).toHaveLength(1);
    // once that is past, nothing comes back
    const noon = planPhone(state, localToUtc('2026-10-26T12:00', TZ), OPTIONS);
    expect(noon.alarms.some((a) => a.block_id === 'late')).toBe(false);
  });

  it('syncs quietly every day, and asks to be opened when it could not for two weeks', () => {
    const { alarms } = plan(makeState());
    const syncs = alarms.filter((a) => a.kind === 'sync');
    expect(syncs).toHaveLength(14);
    expect(syncs.every((a) => a.mode === 'silent')).toBe(true);
    // before the day starts
    expect(syncs.every((a) => localTime(a.at, TZ) > '03:00' && localTime(a.at, TZ) < '06:00')).toBe(true);
    const refresh = alarms.filter((a) => a.kind === 'refresh');
    expect(kinds(refresh)).toEqual(['refresh 11-07 18:00']);
  });
});

describe('what the phone is told', () => {
  it('stays silent with notifications off', () => {
    const state = makeState({ reminders: [reminder('r1', 'Water', '18:00')] });
    state.profile.notifications_enabled = false;
    expect(plan(state)).toMatchObject({ alarms: [], groups: [] });
  });

  it('hides titles', () => {
    const state = makeState({ reminders: [reminder('r1', 'Doctor', '18:00')] });
    state.profile.hide_titles = true;
    const text = JSON.stringify(plan(state).alarms.map((a) => [a.title, a.body]));
    for (const secret of ['Cloud', 'Training', 'AI Agent', 'Doctor']) expect(text).not.toContain(secret);
    expect(about(plan(state).alarms, 's_sun25')[0].title).toBe('Focus session in {in}');
  });

  it('speaks Roman Urdu', () => {
    const state = makeState();
    state.profile.language = 'ur-Latn';
    const mine = about(plan(state).alarms, 's_sun25');
    expect(mine[0].title).toBe('Cloud Data Engineering labs {in} mein');
    expect(mine[2].body).toBe('Waqt ho gaya, 6:00–7:00 PM');
    expect(mine[3].title).toBe('Cloud Data Engineering labs ka waqt ho gaya');
    expect(mine[3].buttons.map((b) => b.label)).toEqual(['Shuru karein', '10 minute baad', 'Aaj nahi']);
    expect(plan(state).settings.words.answer).toBe('Uthayein');
  });

  it('writes times the way the phone does', () => {
    const lead = about(plan(makeState(), NOW, { ...OPTIONS, h24: true }).alarms, 's_sun25')[0];
    expect(lead.body).toContain('18:00–19:00');
  });

  it('gives every alarm its own name, a use-by time and no more than three buttons', () => {
    const state = makeState({ reminders: [reminder('r1', 'Water', '18:00'), reminder('r2', 'Walk', '18:00', { mode: 'notify' })] });
    state.goals[0].deadline = '2026-11-02';
    const { alarms, groups } = plan(state);
    expect(new Set(alarms.map((a) => a.id)).size).toBe(alarms.length);
    for (const a of alarms) {
      expect(a.id.length).toBeLessThanOrEqual(120);
      expect(a.id).not.toContain('#');
      expect(a.until).toBeGreaterThan(a.at);
      expect(a.buttons.length).toBeLessThanOrEqual(3);
      expect(a.buttons.every((b) => b.id && b.label)).toBe(true);
      if (a.mode !== 'silent') expect(a.title).toBeTruthy();
      if (a.group) expect(groups).toContain(a.group);
    }
  });

  it('has every word the phone side asks for, in both languages', () => {
    const native = ['h', 'h1', 'min', 'calling', 'answer', 'decline', 'later', 'connecting', 'hang_up', 'missed', 'missed_again', 'busy', 'call_back', 'ok', 'snoozed', 'reminding', 'skipped', 'done', 'extended', 'finish', 'extend'];
    for (const words of Object.values(PHONE_WORDS)) {
      expect(Object.keys(words).sort()).toEqual([...native].sort());
      for (const key of ['snoozed', 'reminding', 'extended'] as const) expect(words[key]).toContain('{time}');
    }
  });

  it('stays the same when nothing changed, so the phone is left alone', () => {
    const later = new Date(NOW.getTime() + 60_000);
    const strip = (p: ReturnType<typeof plan>) => p.alarms.filter((a) => a.kind !== 'sync' && a.kind !== 'refresh');
    expect(strip(plan(makeState(), later))).toEqual(strip(plan(makeState())));
  });

  it('works in the zone you live in, also when the clocks change', () => {
    // New York goes back an hour on 1 November 2026
    const state = makeState({ commitments: [commitment('c1', 'Class', [0], '10:00', 60)], reminders: [reminder('r', 'Water', '09:00', { mode: 'notify', lead_min: 0 })], blocks: [] });
    state.profile.timezone = 'America/New_York';
    const mine = plan(state).alarms.filter((a) => a.reminder_id === 'r');
    expect(new Set(mine.map((a) => localTime(a.at, 'America/New_York')))).toEqual(new Set(['09:00']));
  });
});
