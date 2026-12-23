import { describe, expect, it } from '@jest/globals';
import { advice, averageSession, axisTop, bestDay, bestHours, byPart, byWeekday, hourBars, hourMark, inTheWay, lateLabel, trendDays, weekBars } from '../insights';
import type { Insights } from '../types';

const TODAY = '2026-10-25'; // a Sunday

function insights(over: Partial<Insights> = {}): Insights {
  return {
    days: 84,
    sessions: { done: 0, missed: 0, skipped: 0, minutes: 0, planned_minutes: 0, avg_rating: null, avg_late_min: null },
    by_day: [], by_hour: [], by_goal: [], reasons: [], longest_streak: 0,
    ...over,
  };
}
const day = (date: string, minutes: number, done = 1, missed = 0, skipped = 0) => ({ day: date, minutes, done, missed, skipped });
const hour = (h: number, minutes: number, done: number, lost = 0) => ({ hour: h, minutes, done, lost, rating: null });

describe('the last weeks', () => {
  it('asks for whole weeks: from the Monday eleven weeks ago to today', () => {
    expect(trendDays('2026-10-19')).toBe(78); // a Monday: 11 weeks and today
    expect(trendDays(TODAY)).toBe(84);
  });

  it('draws every week from the first one with a session, also the empty ones', () => {
    const i = insights({ by_day: [day('2026-09-22', 60), day('2026-10-12', 90, 1, 1), day('2026-10-18', 30), day('2026-10-24', 45, 1, 0, 2)] });
    const weeks = weekBars(i, TODAY);
    expect(weeks.map((w) => [w.monday, w.minutes, w.done, w.due])).toEqual([
      ['2026-09-21', 60, 1, 1],
      ['2026-09-28', 0, 0, 0],
      ['2026-10-05', 0, 0, 0],
      ['2026-10-12', 120, 2, 3],
      ['2026-10-19', 45, 1, 3],
    ]);
  });

  it('shows at least four weeks and at most twelve', () => {
    expect(weekBars(insights(), TODAY).map((w) => w.monday)).toEqual(['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19']);
    const old = weekBars(insights({ by_day: [day('2026-01-05', 60)] }), TODAY);
    expect(old).toHaveLength(12);
    expect(old[0].monday).toBe('2026-08-03');
  });

  it('knows which days of the week are kept', () => {
    const i = insights({ by_day: [day('2026-10-12', 60), day('2026-10-19', 60, 1, 1), day('2026-10-24', 0, 0, 1)] });
    const days = byWeekday(i);
    expect(days.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 0]); // Monday first
    expect(days[0]).toEqual({ weekday: 1, done: 2, due: 3, minutes: 120 });
    expect(days[5]).toEqual({ weekday: 6, done: 0, due: 1, minutes: 0 });
  });
});

describe('the best day', () => {
  it('is named when it stands out', () => {
    const i = insights({ by_day: [day('2026-10-12', 200, 4), day('2026-10-13', 60, 1, 2), day('2026-10-14', 60, 1)] });
    expect(bestDay(i)).toMatchObject({ weekday: 1, done: 4, due: 4 });
    expect(bestDay(insights({ by_day: [day('2026-10-12', 200, 4)] }))).toBeNull(); // nothing to compare with
    expect(bestDay(insights({ by_day: [day('2026-10-12', 200, 4), day('2026-10-13', 200, 3)] }))).toBeNull(); // both are kept
  });
});

describe('the time of day', () => {
  it('draws the hours that are used, without holes', () => {
    const bars = hourBars(insights({ by_hour: [hour(20, 300, 5), hour(17, 30, 1)] }));
    expect(bars.map((b) => b.hour)).toEqual([15, 16, 17, 18, 19, 20]); // at least six
    expect(bars.map((b) => b.minutes)).toEqual([0, 0, 30, 0, 0, 300]);
    expect(hourBars(insights({ by_hour: [hour(0, 30, 1), hour(23, 30, 1)] }))).toHaveLength(24);
    expect(hourBars(insights())).toEqual([]);
  });

  it('finds the two hours with the most deep work', () => {
    expect(bestHours(insights({ by_hour: [hour(9, 100, 2), hour(20, 300, 5), hour(21, 120, 2)] }))).toEqual({ from: 20, to: 22, share: 420 / 520 });
    expect(bestHours(insights({ by_hour: [hour(23, 100, 2)] }))).toEqual({ from: 23, to: 24, share: 1 });
    // nothing done yet
    expect(bestHours(insights({ by_hour: [hour(9, 0, 0, 3)] }))).toBeNull();
  });

  it('compares the parts of the day', () => {
    const parts = byPart(insights({ by_hour: [hour(5, 60, 1, 1), hour(9, 60, 1, 2), hour(13, 60, 1), hour(20, 60, 3, 1), hour(23, 60, 1), hour(2, 60, 1)] }));
    expect(parts).toEqual([
      { part: 'Morning', done: 2, due: 5 },
      { part: 'Afternoon', done: 1, due: 1 },
      { part: 'Evening', done: 3, due: 4 },
      { part: 'Night', done: 2, due: 2 },
    ]);
  });
});

describe('in words', () => {
  it('says how punctual the starts are', () => {
    expect(lateLabel(null)).toBeNull();
    expect(lateLabel(0)).toBe('On time');
    expect(lateLabel(2)).toBe('On time');
    expect(lateLabel(6)).toBe('6 min late');
  });

  it('says how long a usual session is', () => {
    expect(averageSession(insights())).toBeNull();
    expect(averageSession(insights({ sessions: { done: 3, missed: 0, skipped: 0, minutes: 160, planned_minutes: 180, avg_rating: null, avg_late_min: null } }))).toBe(53);
  });
});

describe('advice', () => {
  const sessions = (over: Partial<Insights['sessions']> = {}) => ({ done: 17, missed: 4, skipped: 2, minutes: 900, planned_minutes: 1200, avg_rating: 4, avg_late_min: 0, ...over });

  it('says nothing before there is something to say', () => {
    expect(advice(insights({ sessions: sessions({ done: 3, missed: 1, skipped: 0 }), by_hour: [hour(9, 0, 0, 4)] }), null, TODAY)).toBeNull();
  });

  it('moves sessions from the part of the day that fails to the one that works', () => {
    const i = insights({ sessions: sessions(), by_hour: [hour(8, 120, 3, 6), hour(20, 700, 14, 2)] });
    expect(advice(i, null, TODAY)).toEqual({ text: 'Evenings work for you: 14 of 16 sessions kept. Mornings do not: 3 of 9. Move the morning ones to the evening.', go: 'goals' });
  });

  it('notices late starts', () => {
    const i = insights({ sessions: sessions({ avg_late_min: 14 }), by_hour: [hour(20, 900, 17, 6)] });
    expect(advice(i, null, TODAY)).toEqual({ text: 'You start 14 min late on average. Let the call come closer to the start, or plan the sessions a little later.', go: 'alerts' });
  });

  it('notices the day that never works', () => {
    const by_day = ['2026-09-24', '2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22'].map((d, n) => day(d, n ? 0 : 60, n ? 0 : 1, n ? 1 : 0));
    const i = insights({ sessions: sessions(), by_day: [...by_day, day('2026-10-19', 600, 16, 2)], by_hour: [hour(20, 900, 17, 6)] });
    expect(advice(i, null, TODAY)).toEqual({ text: 'Thursdays are hard: 1 of 5 sessions kept. Take them out of the rhythm, or pick another time that day.', go: 'goals' });
  });

  it('notices a reason that comes back', () => {
    const i = insights({ sessions: sessions({ skipped: 5 }), by_hour: [hour(20, 900, 17, 6)], reasons: [{ reason: 'Too tired', times: 4 }, { reason: 'Travelling', times: 1 }] });
    expect(advice(i, null, TODAY)).toEqual({ text: '“Too tired” stopped you 4 times. Shorter sessions, or an earlier hour, may be easier to keep.', go: 'goals' });
  });

  it('offers a bigger target after three good weeks', () => {
    const by_day = [day('2026-09-29', 400, 5), day('2026-10-06', 400, 5), day('2026-10-13', 390, 5), day('2026-10-20', 60, 2)];
    const i = insights({ sessions: sessions({ missed: 0, skipped: 0 }), by_day, by_hour: [hour(20, 900, 17, 0)] });
    expect(advice(i, 360, TODAY)).toEqual({ text: 'You reached your weekly target three weeks in a row. Ready for a bigger one?', go: 'target' });
    expect(advice(i, 395, TODAY)).toBeNull(); // the last full week was short of it
  });
});

describe('the axis', () => {
  it('ends at a round number of hours with a round half', () => {
    expect([0, 45, 61, 200, 250, 601, 725].map((m) => axisTop(m) / 60)).toEqual([1, 1, 2, 4, 6, 12, 16]);
    expect(axisTop(25_000) / 60).toBe(500);
    expect(hourMark(60)).toBe('1h');
    expect(hourMark(30)).toBe('30m');
  });
});

describe('what got in the way', () => {
  it('counts what never started, the reasons, and skips without one', () => {
    const i = insights({
      sessions: { done: 9, missed: 6, skipped: 7, minutes: 0, planned_minutes: 0, avg_rating: null, avg_late_min: null },
      reasons: [{ reason: 'Too tired', times: 4 }, { reason: 'Guests came', times: 1 }],
    });
    expect(inTheWay(i)).toEqual([{ what: 'Not started', times: 6 }, { what: 'Too tired', times: 4 }, { what: 'Skipped, no reason given', times: 2 }, { what: 'Guests came', times: 1 }]);
    expect(inTheWay(insights())).toEqual([]);
  });
});
