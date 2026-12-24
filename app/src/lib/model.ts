// Pure functions that turn the app state into what the screens show. No React here,
// so they are unit-tested directly.

import { type DayReminder, remindersOn, wholeDay } from './agenda';
import type { AppState, Block, Goal, Profile, Rule } from './types';
import {
  addDays,
  daysBetween,
  localDate,
  localMinutes,
  localTime,
  localToUtc,
  MONDAY_FIRST,
  minutesBetween,
  minutesToTime,
  partOfDay,
  timeToMinutes,
  WEEKDAY_LETTERS,
  WEEKDAYS_LONG,
  WEEKDAYS_SHORT,
  weekdayOf,
} from './time';

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
export const numberWord = (n: number) => (n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : String(n));
const plural = (n: number, word: string) => `${word}${n === 1 ? '' : 's'}`;

export const isOpenSession = (b: Block) =>
  b.kind === 'session' && (b.status === 'planned' || b.status === 'snoozed' || b.status === 'in_progress');
export const holdsTime = (b: Block) => b.status !== 'cancelled' && b.status !== 'skipped';
/** Its length as planned: finishing early gives the rest of the time back, "10 more minutes" adds some. */
export const plannedMinutes = (b: Block): number => b.planned_min ?? minutesBetween(b.starts_at, b.ends_at);
/** Minutes of deep work in it. */
export const doneMinutes = (b: Block): number => (b.status === 'done' ? (b.minutes_done ?? plannedMinutes(b)) : 0);

export function greeting(now: Date, tz: string, name: string): string {
  const first = name.trim().split(/\s+/)[0];
  const part = partOfDay(localMinutes(now, tz));
  return `Good ${part}${first ? `, ${first}` : ''}.`;
}

export function blocksOn(blocks: Block[], date: string, tz: string): Block[] {
  return blocks
    .filter((b) => localDate(b.starts_at, tz) === date)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

/** Missed sessions from the last week that have not been moved or redone. */
export function missedSessions(state: AppState, now: Date): Block[] {
  const tz = state.profile.timezone;
  const since = addDays(localDate(now, tz), -7);
  return state.blocks
    .filter((b) => b.kind === 'session' && b.status === 'missed' && localDate(b.starts_at, tz) >= since)
    .sort((a, b) => b.starts_at.localeCompare(a.starts_at));
}

/** "One session left today, two other things planned and one to reschedule." */
export function todaySummary(state: AppState, now: Date): string {
  const { items, reminders } = wholeDay(state, localDate(now, state.profile.timezone), now);
  const sessions = items.filter((b) => b.kind === 'session').length;
  const others = items.length - sessions;
  const missed = missedSessions(state, now).length;
  const parts: string[] = [];
  const count = (n: number, first: string, further: string) => {
    if (n) parts.push(parts.length ? `${numberWord(n).toLowerCase()} ${further}` : `${numberWord(n)} ${first} left today`);
  };
  count(sessions, plural(sessions, 'session'), '');
  count(others, plural(others, 'thing'), `other ${plural(others, 'thing')} planned`);
  count(reminders.length, plural(reminders.length, 'reminder'), plural(reminders.length, 'reminder'));
  if (!parts.length) parts.push('Nothing left on your schedule today');
  if (missed) parts.push(`${numberWord(missed).toLowerCase()} to reschedule`);
  return `${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}.`;
}

export interface Next {
  /** When it begins, epoch ms. */
  at: number;
  /** A session or an appointment... */
  block?: Block;
  /** ...or a reminder of your own. */
  reminder?: DayReminder;
}

/**
 * What the Up next card shows: a session that runs or can still be started, else whatever
 * begins first. Your own reminders count too, up to a week ahead.
 */
export function nextUp(state: AppState, now: Date): Next | null {
  const at = now.getTime();
  const ahead: Next[] = state.blocks
    .filter((b) => (isOpenSession(b) ? new Date(b.ends_at).getTime() > at : (b.status === 'planned' || b.status === 'snoozed') && new Date(b.starts_at).getTime() > at))
    .map((block) => ({ at: new Date(block.starts_at).getTime(), block }));
  const today = localDate(now, state.profile.timezone);
  for (let day = 0; day <= 7; day++) {
    const [reminder] = remindersOn(state, addDays(today, day), now);
    if (!reminder) continue;
    ahead.push({ at: reminder.at, reminder });
    break;
  }
  return ahead.reduce<Next | null>((first, x) => (first && first.at <= x.at ? first : x), null);
}

export function goalById(state: AppState, id: string | null | undefined): Goal | undefined {
  return id ? state.goals.find((g) => g.id === id) : undefined;
}

/** Share of the plan done (milestones), 0–1. */
/** The milestones done; without any, the sessions done of all there will be. */
export function goalProgress(goal: Goal, tz: string): number {
  if (goal.milestones.length) return milestonesDone(goal) / goal.milestones.length;
  return goal.status === 'done' ? 1 : Math.min(1, goal.sessions_done / sessionNumber(goal, tz).of);
}

export function currentMilestone(goal: Goal) {
  return goal.milestones.find((m) => !m.done_at) ?? null;
}

export function milestonesDone(goal: Goal): number {
  return goal.milestones.filter((m) => m.done_at).length;
}

/** The goal's sessions from now on, the running one included, in the order they come. */
export function goalSessions(state: Pick<AppState, 'blocks'>, goal: Goal, now: Date): Block[] {
  return state.blocks
    .filter((b) => b.goal_id === goal.id && isOpenSession(b) && new Date(b.ends_at) > now)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

export function goalNextSession(state: Pick<AppState, 'blocks'>, goal: Goal, now: Date): Block | null {
  return goalSessions(state, goal, now)[0] ?? null;
}

/** "M·W·S" in Monday-first order. */
export function cadenceLetters(weekdays: number[]): string {
  return MONDAY_FIRST.filter((d) => weekdays.includes(d)).map((d) => WEEKDAY_LETTERS[d]).join('·');
}

/** "Mon · Wed · Sat" */
export function cadenceShort(weekdays: number[]): string {
  return MONDAY_FIRST.filter((d) => weekdays.includes(d)).map((d) => WEEKDAYS_SHORT[d]).join(' · ');
}

/** "Mondays" / "Sundays" / "Mon, Wed" for a set of days. */
export function daysPhrase(weekdays: number[]): string {
  const days = MONDAY_FIRST.filter((d) => weekdays.includes(d));
  if (days.length === 7) return 'Every day';
  if (days.length === 1) return `${WEEKDAYS_LONG[days[0]]}s`;
  return days.map((d) => WEEKDAYS_SHORT[d]).join(', ');
}

/** The deadline in two short lines ("12 days", "until the deadline") and in one ("12 days left"). */
export function deadlineIn(goal: Pick<Goal, 'deadline'>, now: Date, tz: string): { big: string; small: string; short: string; late: boolean } {
  const days = daysBetween(localDate(now, tz), goal.deadline);
  if (days === 0) return { big: 'Today', small: 'is the deadline', short: 'Due today', late: false };
  const big = `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`;
  return days > 0 ? { big, small: 'until the deadline', short: `${big} left`, late: false } : { big, small: 'past the deadline', short: `${big} late`, late: true };
}

/** Sessions a rhythm gives from `from` (exclusive) to `to` (inclusive), both local dates. */
export function sessionsBetween(weekdays: number[], from: string, to: string): number {
  let n = 0;
  const days = daysBetween(from, to);
  for (let i = 1; i <= days; i++) if (weekdays.includes(weekdayOf(addDays(from, i)))) n++;
  return n;
}

/** The goal's start date while it is still ahead, else null. */
export function startsLater(goal: Pick<Goal, 'start_date'>, today: string): string | null {
  return goal.start_date && goal.start_date > today ? goal.start_date : null;
}

/** "Deep work · session 3 of 22" numbers for a goal. */
export function sessionNumber(goal: Goal, tz: string): { n: number; of: number } {
  const created = localDate(goal.created_at, tz);
  const start = addDays(goal.start_date && goal.start_date > created ? goal.start_date : created, -1);
  const total = goal.rule ? sessionsBetween(goal.rule.weekdays, start, goal.deadline) : 0;
  const n = goal.sessions_done + 1;
  return { n, of: Math.max(total, n) };
}

/** "19:50" for 20:00 with a reminder 10 minutes before. */
export function timeBefore(time: string, minutes: number): string {
  return minutesToTime(timeToMinutes(time) - minutes);
}

/** The minutes that count for a goal or a series: its own, or the usual ones (0: off). */
export function usualTimes(of: Pick<Rule, 'lead_min' | 'call_lead_min'>, profile: Pick<Profile, 'default_lead_min' | 'default_call_min'>) {
  return { lead: of.lead_min ?? profile.default_lead_min, call: of.call_lead_min ?? profile.default_call_min };
}

/** Pairs of blocks that overlap (should always be zero; the database forbids it). */
export function overlapCount(blocks: Block[]): number {
  const live = blocks.filter(holdsTime).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  let n = 0;
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length && live[j].starts_at < live[i].ends_at; j++) n++;
  }
  return n;
}

// ───────────────────────── insights
export interface DayBar {
  date: string;
  letter: string;
  plannedMin: number;
  doneMin: number;
  missedMin: number;
  isToday: boolean;
}

export interface WeekStats {
  start: string; // Monday
  end: string; // Sunday
  shownUp: number;
  due: number;
  rate: number; // 0–1
  doneMin: number;
  plannedMin: number;
  days: DayBar[];
  /** In the order of the goals; deep work without a goal comes last. */
  byGoal: { goalId: string | null; title: string; doneMin: number; plannedMin: number; today: boolean }[];
  /** Missed and skipped, in order. */
  lost: Block[];
}

export function weekStats(state: Pick<AppState, 'goals' | 'profile'>, blocks: Block[], monday: string, now: Date): WeekStats {
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const end = addDays(monday, 6);
  const sessions = blocks
    .filter((b) => {
      const d = localDate(b.starts_at, tz);
      return b.kind === 'session' && b.status !== 'cancelled' && d >= monday && d <= end;
    })
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const sum = (list: Block[], minutes: (b: Block) => number) => list.reduce((n, b) => n + minutes(b), 0);
  const days: DayBar[] = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(monday, i);
    const on = sessions.filter((b) => localDate(b.starts_at, tz) === date);
    return {
      date,
      letter: WEEKDAY_LETTERS[weekdayOf(date)],
      plannedMin: sum(on, plannedMinutes),
      doneMin: sum(on, doneMinutes),
      missedMin: sum(on.filter((b) => b.status === 'missed'), plannedMinutes),
      isToday: date === today,
    };
  });
  const lost = sessions.filter((b) => b.status === 'missed' || b.status === 'skipped');
  const shownUp = sessions.filter((b) => b.status === 'done').length;
  const due = shownUp + lost.length;
  const byGoal = [...state.goals, null]
    .map((g) => {
      const mine = sessions.filter((b) => b.goal_id === (g?.id ?? null));
      return {
        goalId: g?.id ?? null,
        title: g?.title ?? 'Other deep work',
        doneMin: sum(mine, doneMinutes),
        plannedMin: sum(mine, plannedMinutes),
        today: mine.some((b) => localDate(b.starts_at, tz) === today && isOpenSession(b)),
      };
    })
    .filter((g) => g.plannedMin > 0);
  return {
    start: monday,
    end,
    shownUp,
    due,
    rate: due ? shownUp / due : 0,
    doneMin: sum(sessions, doneMinutes),
    plannedMin: sum(sessions, plannedMinutes),
    days,
    byGoal,
    lost,
  };
}

/**
 * Minutes of deep work this week (from `monday`) beyond what last week had by the same
 * moment; null when last week had none, so there is nothing to compare with.
 */
export function aheadOfLastWeek(blocks: Block[], monday: string, now: Date, tz: string): number | null {
  const done = (from: Date, to: Date) =>
    blocks.reduce((n, b) => {
      const at = new Date(b.starts_at);
      return b.kind === 'session' && at >= from && at < to ? n + doneMinutes(b) : n;
    }, 0);
  const then = localToUtc(`${addDays(localDate(now, tz), -7)}T${localTime(now, tz)}`, tz);
  const before = done(localToUtc(addDays(monday, -7), tz), then);
  return before ? done(localToUtc(monday, tz), now) - before : null;
}

/** "3 in a row since Monday." */
export function streakLine(streak: { count: number; since: string | null }, tz: string, now: Date): string | null {
  if (!streak.count || !streak.since) return null;
  const since = localDate(streak.since, tz);
  const days = daysBetween(since, localDate(now, tz));
  const when = days === 0 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? WEEKDAYS_LONG[weekdayOf(since)] : `${days} days ago`;
  return `${streak.count} in a row since ${when}.`;
}

/** Where things sit on the Your day ribbon: 06–24, or the whole day when something is earlier. */
export function dayRibbon(blocks: Block[], now: Date, tz: string) {
  const nowMin = localMinutes(now, tz);
  const today = localDate(now, tz);
  const mine = blocks.filter((b) => holdsTime(b) && localDate(b.starts_at, tz) === today);
  const early = nowMin < 360 || mine.some((b) => localMinutes(b.starts_at, tz) < 360);
  const [from, to] = [early ? 0 : 360, 1440];
  const pos = (minutes: number) => Math.min(1, Math.max(0, (minutes - from) / (to - from)));
  return {
    now: pos(nowMin),
    hours: early ? [0, 4, 8, 12, 16, 20, 24] : [6, 9, 12, 15, 18, 21, 24],
    items: mine
      .map((b) => {
        const start = localMinutes(b.starts_at, tz);
        const end = localDate(b.ends_at, tz) === today ? localMinutes(b.ends_at, tz) : 24 * 60;
        return { block: b, left: pos(start), right: pos(end) };
      })
      .filter((i) => i.right > i.left),
  };
}

/** The hours a week drawing has to show: 8 to 22, wider when something is earlier or later. */
export function hourSpan(times: { startMin: number; endMin: number }[]): [number, number] {
  let [from, to] = [8, 22];
  for (const { startMin, endMin } of times) {
    from = Math.min(from, Math.floor(startMin / 120) * 2);
    to = Math.max(to, Math.min(24, Math.ceil(endMin / 120) * 2));
  }
  return [from, to];
}

/** Minutes from midnight; what runs into the next day ends at 24:00. */
export function daySpan(b: Pick<Block, 'starts_at' | 'ends_at'>, tz: string): { startMin: number; endMin: number } {
  const sameDay = localDate(b.ends_at, tz) === localDate(b.starts_at, tz);
  return { startMin: localMinutes(b.starts_at, tz), endMin: sameDay ? localMinutes(b.ends_at, tz) : 1440 };
}

export function weekdayName(date: string): string {
  return WEEKDAYS_LONG[weekdayOf(date)];
}

/** Words that only join, count or say that something is to be done. */
const FILLERS = new Set(
  `finish write the a an my do training learn build study of and for to with in on at by from or is it one two three four five first next
  ka ki ke ko se mein par aur wala wali wale saath sath karna krna jana hai
  کا کی کے کو سے میں پر اور والا والی ساتھ کرنا جانا ہے`.split(/\s+/),
);

/** A one-word label for a small block: "Finish AI Agent portfolio project" → "AI",
 *  "Write the freelance case study" → "Case", "Cloud Data Engineering labs" → "Labs". */
export function shortLabel(title: string): string {
  // letters, digits and spaces only (Latin and Urdu script)
  const words = title.replace(/[^A-Za-z0-9\u00C0-\u024F\u0600-\u06FF\s]/g, '').split(/\s+/).filter(Boolean);
  const candidates = words.filter((w) => !FILLERS.has(w.toLowerCase()) && w.length >= 2 && !/^\d+$/.test(w));
  const pool = candidates.length ? candidates : words.slice(0, 1);
  // the shortest word says the most in the least space; ties go to the later word
  const pick = pool.reduce((best, w) => (w.length <= best.length ? w : best), pool[0] ?? '');
  const word = pick.length > 6 ? pick.slice(0, 6) : pick;
  return word === word.toUpperCase() ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}
