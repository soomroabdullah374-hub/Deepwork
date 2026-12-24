import { describe, expect, it } from '@jest/globals';
import { savedDays } from '../api';
import {
  aheadOfLastWeek, cadenceLetters, dayRibbon, daySpan, deadlineIn, goalProgress, greeting, hourSpan, missedSessions, nextUp,
  overlapCount, sessionNumber, sessionsBetween, shortLabel, timeBefore, todaySummary, usualTimes, weekStats,
} from '../model';
import { addDays, localToUtc } from '../time';
import { block, makeState, NOW, reminder, TZ } from './fixtures';

describe('Today', () => {
  it('greets by local time of day', () => {
    expect(greeting(NOW, TZ, 'Abdullah Soomro')).toBe('Good evening, Abdullah.');
    expect(greeting(new Date('2026-10-25T03:00:00Z'), TZ, '')).toBe('Good morning.');
  });

  it('summarises what is left and what to reschedule', () => {
    const state = makeState();
    expect(todaySummary(state, NOW)).toBe('One session left today and one to reschedule.');
    state.blocks.push(block('gym', 'commitment', 'Gym', '2026-10-25T18:00', '2026-10-25T19:00'), block('tea', 'commitment', 'Tea', '2026-10-25T21:30', '2026-10-25T22:00'));
    expect(todaySummary(state, NOW)).toBe('One session left today, two other things planned and one to reschedule.');
    // what is over, skipped or on another day does not count
    state.blocks = [block('early', 'commitment', 'Walk', '2026-10-25T07:00', '2026-10-25T08:00'), { ...block('no', 'session', 'No', '2026-10-25T20:00', '2026-10-25T21:00'), status: 'skipped' }];
    expect(todaySummary(state, NOW)).toBe('Nothing left on your schedule today.');
  });

  it('counts what there is when there is no goal', () => {
    const state = makeState({ goals: [], blocks: [block('gym', 'commitment', 'Gym', '2026-10-25T18:00', '2026-10-25T19:00')], reminders: [] });
    expect(todaySummary(state, NOW)).toBe('One thing left today.');
    state.reminders = [reminder('r1', 'Call Ammi', '18:45'), reminder('r2', 'Medicine', '21:00')];
    expect(todaySummary(state, NOW)).toBe('One thing left today and two reminders.');
    state.blocks = [];
    expect(todaySummary(state, NOW)).toBe('Two reminders left today.');
  });

  it('shows what really comes next: a session, an appointment or a reminder', () => {
    const state = makeState();
    const next = () => {
      const n = nextUp(state, NOW); // Sunday, 17:15
      return n && (n.block?.id ?? `${n.reminder?.id} ${n.reminder?.title}`);
    };
    expect(next()).toBe('s_sun25'); // 18:00
    state.blocks.push(block('gym', 'commitment', 'Gym', '2026-10-25T17:45', '2026-10-25T18:00'));
    expect(next()).toBe('gym');
    state.reminders = [reminder('r1', 'Call Ammi', '17:30'), reminder('r2', 'Medicine', '17:00'), { ...reminder('r3', 'Off', '17:20'), enabled: false }];
    expect(next()).toBe('r1 Call Ammi');
    // an appointment that has begun is not next, a session whose time has come is: it can still be started
    state.reminders = [];
    state.blocks = [block('work', 'commitment', 'Work', '2026-10-25T09:00', '2026-10-25T18:30'), block('late', 'session', 'Essay', '2026-10-25T20:00', '2026-10-25T21:00')];
    expect(next()).toBe('late');
    state.blocks.push(block('now', 'session', 'Now', '2026-10-25T17:00', '2026-10-25T17:30'));
    expect(next()).toBe('now');
    // only a weekly reminder: its next day
    state.blocks = [];
    state.reminders = [{ ...reminder('bins', 'Bins', '08:00'), weekdays: [3] }];
    expect(new Date(nextUp(state, NOW)!.at).toISOString()).toBe('2026-10-28T03:00:00.000Z');
    state.reminders = [];
    expect(next()).toBeNull();
  });

  it('finds the missed session', () => {
    const state = makeState();
    expect(missedSessions(state, NOW).map((b) => b.id)).toEqual(['s_sat24']);
  });

  it('places blocks on the ribbon, from 6 in the morning or from midnight when something is earlier', () => {
    const r = dayRibbon(makeState().blocks, NOW, TZ);
    expect(r.hours[0]).toBe(6);
    expect(r.now).toBeCloseTo((17.25 - 6) / 18, 5);
    const early = dayRibbon([...makeState().blocks, block('fajr', 'commitment', 'Fajr', '2026-10-25T05:00', '2026-10-25T05:20')], NOW, TZ);
    expect(early.hours[0]).toBe(0);
    expect(early.now).toBeCloseTo(17.25 / 24, 5);
    expect(early.items.map((i) => i.block.id)).toContain('fajr');
    expect(r.items.map((i) => i.block.id)).toEqual(['done1', 's_sun25']);
  });
});

describe('Goals', () => {
  it('measures progress by milestones and shows the cadence', () => {
    const g = makeState().goals[0];
    expect(goalProgress(g, TZ)).toBeCloseTo(0.4);
    expect(cadenceLetters(g.rule!.weekdays)).toBe('M·W·S');
  });

  it('measures it by sessions when there are no milestones', () => {
    const g = { ...makeState().goals[0], milestones: [] };
    const { of } = sessionNumber(g, TZ);
    expect(of).toBeGreaterThan(20);
    expect(goalProgress(g, TZ)).toBeCloseTo(2 / of);
    expect(goalProgress({ ...g, sessions_done: 900 }, TZ)).toBeLessThanOrEqual(1);
    expect(goalProgress({ ...g, status: 'done' }, TZ)).toBe(1);
  });

  it('says how far the deadline is, or how long ago', () => {
    // Sunday 25 Oct 2026
    expect(deadlineIn({ deadline: '2026-11-06' }, NOW, TZ)).toEqual({ big: '12 days', small: 'until the deadline', short: '12 days left', late: false });
    expect(deadlineIn({ deadline: '2026-10-26' }, NOW, TZ)).toMatchObject({ big: '1 day', short: '1 day left' });
    expect(deadlineIn({ deadline: '2026-10-25' }, NOW, TZ)).toEqual({ big: 'Today', small: 'is the deadline', short: 'Due today', late: false });
    expect(deadlineIn({ deadline: '2026-10-22' }, NOW, TZ)).toEqual({ big: '3 days', small: 'past the deadline', short: '3 days late', late: true });
  });

  it('reminds at its own time, else at the usual one', () => {
    const { profile } = makeState();
    const usual = { ...profile, default_lead_min: 30, default_call_min: 10 };
    expect(usualTimes({ lead_min: null, call_lead_min: null }, usual)).toEqual({ lead: 30, call: 10 });
    expect(usualTimes({ lead_min: 5, call_lead_min: 0 }, usual)).toEqual({ lead: 5, call: 0 });
    expect(timeBefore('20:00:00', 30)).toBe('19:30');
    expect(timeBefore('00:05', 10)).toBe('23:55');
  });

  it('draws a week wide enough for what is in it', () => {
    expect(hourSpan([])).toEqual([8, 22]);
    expect(hourSpan([{ startMin: 5 * 60 + 30, endMin: 6 * 60 }, { startMin: 22 * 60, endMin: 23 * 60 + 15 }])).toEqual([4, 24]); // in steps of two hours
    expect(daySpan(block('late', 'commitment', 'Shift', '2026-10-25T22:00', '2026-10-26T06:00'), TZ).startMin).toBe(22 * 60);
  });

  it('counts the sessions a rhythm gives before a deadline', () => {
    expect(sessionsBetween([1, 3, 6], '2026-10-25', '2026-12-15')).toBe(22);
  });

  it('finds overlaps but ignores cancelled blocks', () => {
    const state = makeState();
    expect(overlapCount(state.blocks)).toBe(0);
    const clash = block('x', 'session', 'X', '2026-10-26T15:00', '2026-10-26T16:00');
    expect(overlapCount([...state.blocks, clash])).toBe(1);
    expect(overlapCount([...state.blocks, { ...clash, status: 'cancelled' }])).toBe(0);
  });
});

describe('Insights', () => {
  it('adds up the week Monday to Sunday', () => {
    const state = makeState();
    const w = weekStats(state, state.blocks, '2026-10-19', NOW);
    expect(w.end).toBe('2026-10-25');
    expect(w.shownUp).toBe(3);
    expect(w.due).toBe(4);
    expect(w.rate).toBeCloseTo(0.75);
    expect(w.doneMin).toBe(85 + 90 + 60);
    expect(w.plannedMin).toBe(4 * 90 - 90 + 2 * 60);
    expect(w.days.map((d) => d.letter).join('')).toBe('MTWTFSS');
    expect(w.days[6].isToday).toBe(true);
    expect(w.days[5].missedMin).toBe(90);
  });

  it('counts deep work without a goal, and what did not happen', () => {
    const state = makeState();
    const loose = block('loose', 'session', 'Reading', '2026-10-22T09:00', '2026-10-22T10:00', { commitment_id: 'c9', status: 'done', minutes_done: 50 });
    const tired = block('tired', 'session', 'Finish AI Agent portfolio project', '2026-10-23T20:00', '2026-10-23T21:30', { goal_id: 'g_ai', status: 'skipped', note: 'Too tired' });
    const w = weekStats(state, [...state.blocks, loose, tired], '2026-10-19', NOW);
    expect(w.byGoal.map((g) => [g.title, g.doneMin, g.plannedMin])).toEqual([
      ['Finish AI Agent portfolio project', 175, 360],
      ['Cloud Data Engineering labs', 60, 120],
      ['Other deep work', 50, 60],
    ]);
    expect(w.byGoal[1].today).toBe(true);
    expect(w.lost.map((b) => b.id)).toEqual(['tired', 's_sat24']);
  });

  it('compares this week with last week at the same moment', () => {
    const state = makeState();
    const before = (id: string, start: string, end: string, minutes: number) => block(id, 'session', 'Finish AI Agent portfolio project', start, end, { goal_id: 'g_ai', status: 'done', minutes_done: minutes });
    // now: Sunday 17:15. Last Sunday evening does not count yet.
    const blocks = [...state.blocks, before('w1', '2026-10-14T20:00', '2026-10-14T21:30', 90), before('w2', '2026-10-18T20:00', '2026-10-18T21:30', 80)];
    expect(aheadOfLastWeek(blocks, '2026-10-19', NOW, TZ)).toBe(85 + 90 + 60 - 90);
    // nothing to compare with
    expect(aheadOfLastWeek(state.blocks, '2026-10-19', NOW, TZ)).toBeNull();
  });

  it('has last week, this week and next week on the phone on every day of the week', () => {
    for (let day = 0; day < 7; day++) {
      for (const hour of ['00:05', '12:00', '23:55']) {
        const now = localToUtc(`${addDays('2026-10-19', day)}T${hour}`, TZ);
        const { from, to } = savedDays(now);
        expect(from.getTime()).toBeLessThanOrEqual(localToUtc('2026-10-12', TZ).getTime());
        expect(to.getTime()).toBeGreaterThanOrEqual(localToUtc('2026-11-02', TZ).getTime());
      }
    }
  });
});

describe('labels', () => {
  it('shortens titles for small blocks', () => {
    expect(shortLabel('Finish AI Agent portfolio project')).toBe('AI');
    expect(shortLabel('Write the freelance case study')).toBe('Case');
    expect(shortLabel('Cloud Data Engineering labs')).toBe('Labs');
    expect(shortLabel('Training class')).toBe('Class');
    expect(shortLabel('Gym')).toBe('Gym');
    // a word that says something, not one that only joins or counts
    expect(shortLabel('Read chapter one')).toBe('Read');
    expect(shortLabel('Dinner with friends')).toBe('Dinner');
    expect(shortLabel('Meeting at 10')).toBe('Meetin');
    expect(shortLabel('Ammi ke saath bazaar')).toBe('Ammi');
    expect(shortLabel('One to one')).toBe('One');
    expect(shortLabel('امی کے ساتھ بازار')).toBe('امی');
  });
});
