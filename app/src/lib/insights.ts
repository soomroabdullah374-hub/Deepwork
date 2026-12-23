// What the last twelve weeks say, in numbers and in a sentence. Pure functions over GET /insights.

import { addDays, daysBetween, MONDAY_FIRST, mondayOf, WEEKDAYS_LONG, weekdayOf } from './time';
import type { Insights } from './types';

export const TREND_WEEKS = 12;
const FEWEST_WEEKS = 4;

/** The days to ask for, so the answer holds whole weeks: from the Monday eleven weeks ago to today. */
export const trendDays = (today: string): number => daysBetween(addDays(mondayOf(today), -7 * (TREND_WEEKS - 1)), today) + 1;

interface Kept {
  done: number;
  /** Done, missed and skipped. */
  due: number;
}
const kept = (list: { done: number; lost: number }[]): Kept => ({
  done: list.reduce((n, x) => n + x.done, 0),
  due: list.reduce((n, x) => n + x.done + x.lost, 0),
});
const share = (k: Kept): number => (k.due ? k.done / k.due : 0);
const days = (i: Pick<Insights, 'by_day'>) => i.by_day.map((d) => ({ ...d, lost: d.missed + d.skipped }));

export interface WeekBar extends Kept {
  monday: string;
  minutes: number;
}

/** Every week from the first one with a session up to this one, oldest first; also the empty ones. */
export function weekBars(i: Pick<Insights, 'by_day'>, today: string): WeekBar[] {
  const last = mondayOf(today);
  const first = i.by_day.reduce((min, d) => (d.day < min ? d.day : min), today);
  const weeks = Math.min(TREND_WEEKS, Math.max(FEWEST_WEEKS, daysBetween(mondayOf(first), last) / 7 + 1));
  return Array.from({ length: weeks }, (_, n) => {
    const monday = addDays(last, -7 * (weeks - 1 - n));
    const mine = days(i).filter((d) => mondayOf(d.day) === monday);
    return { monday, minutes: mine.reduce((sum, d) => sum + d.minutes, 0), ...kept(mine) };
  });
}

/** How each day of the week went, Monday first. */
export function byWeekday(i: Pick<Insights, 'by_day'>): (Kept & { weekday: number; minutes: number })[] {
  return MONDAY_FIRST.map((weekday) => {
    const mine = days(i).filter((d) => weekdayOf(d.day) === weekday);
    return { weekday, minutes: mine.reduce((sum, d) => sum + d.minutes, 0), ...kept(mine) };
  });
}

/** Minutes of deep work by the hour it started, from the first used hour to the last, at least six. */
export function hourBars(i: Pick<Insights, 'by_hour'>): (Kept & { hour: number; minutes: number })[] {
  if (!i.by_hour.length) return [];
  const used = i.by_hour.map((h) => h.hour);
  const from = Math.max(0, Math.min(...used, Math.max(...used) - 5));
  const to = Math.max(...used, from + 5);
  return Array.from({ length: to - from + 1 }, (_, n) => {
    const mine = i.by_hour.filter((h) => h.hour === from + n);
    return { hour: from + n, minutes: mine.reduce((sum, h) => sum + h.minutes, 0), ...kept(mine) };
  });
}

/** The two hours in a row in which most deep work starts, and their share of all of it. */
export function bestHours(i: Pick<Insights, 'by_hour'>): { from: number; to: number; share: number } | null {
  const at = (hour: number) => i.by_hour.find((h) => h.hour === hour)?.minutes ?? 0;
  const all = i.by_hour.reduce((sum, h) => sum + h.minutes, 0);
  if (!all) return null;
  const best = i.by_hour
    .filter((h) => h.minutes > 0)
    .map(({ hour }) => ({ from: hour, to: hour + (at(hour + 1) ? 2 : 1), share: (at(hour) + at(hour + 1)) / all }))
    .sort((a, b) => b.share - a.share || a.from - b.from);
  return best[0];
}

/** The day of the week that is kept best, once there is something to compare. */
export function bestDay(i: Pick<Insights, 'by_day'>): (Kept & { weekday: number }) | null {
  const days = byWeekday(i).filter((d) => d.due >= 3);
  if (days.length < 2) return null;
  const [best, next] = days.sort((a, b) => share(b) - share(a) || b.due - a.due);
  return share(best) > share(next) ? best : null;
}

const PARTS = [
  { part: 'Morning', from: 4, to: 12 },
  { part: 'Afternoon', from: 12, to: 17 },
  { part: 'Evening', from: 17, to: 22 },
  { part: 'Night', from: 22, to: 28 },
];

/** How many sessions were kept in each part of the day. */
export function byPart(i: Pick<Insights, 'by_hour'>): (Kept & { part: string })[] {
  return PARTS.map(({ part, from, to }) => ({
    part,
    ...kept(i.by_hour.filter(({ hour }) => (hour >= from && hour < to) || (hour + 24 >= from && hour + 24 < to))),
  })).filter((p) => p.due > 0);
}

export function lateLabel(minutes: number | null): string | null {
  if (minutes === null) return null;
  return minutes <= 2 ? 'On time' : `${minutes} min late`;
}

/** The usual length of a finished session, in minutes. */
export function averageSession({ sessions }: Pick<Insights, 'sessions'>): number | null {
  return sessions.done ? Math.round(sessions.minutes / sessions.done) : null;
}

const TOPS = [1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 30, 40, 50, 60, 80, 100];

/** Where an axis of hours ends, in minutes: a round number whose half is round too. */
export const axisTop = (minutes: number): number => 60 * (TOPS.find((h) => h * 60 >= minutes) ?? Math.ceil(minutes / 6000) * 100);

/** "6h", "30m" */
export const hourMark = (minutes: number): string => (minutes % 60 ? `${minutes}m` : `${minutes / 60}h`);

/** Why sessions were not kept, the most frequent first. */
export function inTheWay({ sessions, reasons }: Pick<Insights, 'sessions' | 'reasons'>): { what: string; times: number }[] {
  const silent = sessions.skipped - reasons.reduce((n, r) => n + r.times, 0);
  return [
    { what: 'Not started', times: sessions.missed },
    ...reasons.map((r) => ({ what: r.reason, times: r.times })),
    { what: 'Skipped, no reason given', times: silent },
  ]
    .filter((r) => r.times > 0)
    .sort((a, b) => b.times - a.times);
}

export interface Advice {
  text: string;
  /** Where it can be changed: the rhythm of a goal, the reminder times, or the weekly target. */
  go: 'goals' | 'alerts' | 'target';
}

const REASON_TIPS: Record<string, string> = {
  'Too tired': 'Shorter sessions, or an earlier hour, may be easier to keep.',
  'Something came up': 'Try moving a session instead of skipping it: the app finds a free time.',
  Travelling: 'A shorter rhythm for those weeks keeps the habit going.',
  'Not important now': 'Give that goal a rest, and its hours to the others.',
};

/** One thing to try, when the numbers are clear enough to say it. */
export function advice(i: Insights, target: number | null, today: string): Advice | null {
  const { done, missed, skipped, avg_late_min: late } = i.sessions;
  if (done + missed + skipped < 8) return null;

  const parts = byPart(i).filter((p) => p.due >= 4).sort((a, b) => share(b) - share(a));
  const [good, bad] = [parts[0], parts.at(-1)];
  if (good && bad && share(good) >= 0.75 && share(bad) <= 0.5) {
    return {
      text:
        `${good.part}s work for you: ${good.done} of ${good.due} sessions kept. ${bad.part}s do not: ${bad.done} of ${bad.due}. ` +
        `Move the ${bad.part.toLowerCase()} ones to the ${good.part.toLowerCase()}.`,
      go: 'goals',
    };
  }

  if (late !== null && late >= 10 && done >= 5) {
    return { text: `You start ${late} min late on average. Let the call come closer to the start, or plan the sessions a little later.`, go: 'alerts' };
  }

  const hard = byWeekday(i).filter((d) => d.due >= 4).sort((a, b) => share(a) - share(b))[0];
  if (hard && share(hard) <= 0.4) {
    return {
      text: `${WEEKDAYS_LONG[hard.weekday]}s are hard: ${hard.done} of ${hard.due} sessions kept. Take them out of the rhythm, or pick another time that day.`,
      go: 'goals',
    };
  }

  const again = i.reasons.find((r) => r.times >= 3 && r.reason !== 'Not feeling well');
  if (again) {
    return { text: `“${again.reason}” stopped you ${again.times} times. ${REASON_TIPS[again.reason] ?? 'Another hour may be easier to keep.'}`, go: 'goals' };
  }

  // the last three weeks that are over
  const full = weekBars(i, today).slice(0, -1).slice(-3);
  if (target && full.length === 3 && full.every((w) => w.minutes >= target)) {
    return { text: 'You reached your weekly target three weeks in a row. Ready for a bigger one?', go: 'target' };
  }
  return null;
}
