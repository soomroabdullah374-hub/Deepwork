// What is on a day, as the reminders, the calls and the screens tell it. Pure functions.

import type { AppState, Block, Profile, Reminder } from './types';
import { addDays, hhmm, localDate, localMinutes, localToUtc, weekdayOf } from './time';

const LIVE = new Set<Block['status']>(['planned', 'snoozed', 'in_progress']);

/** Everything on `date` that is planned or running and not over at `from`, in order. */
export function agenda(state: Pick<AppState, 'blocks' | 'profile'>, date: string, from: Date | number = 0): Block[] {
  const tz = state.profile.timezone;
  const at = new Date(from).getTime();
  return state.blocks
    .filter((b) => LIVE.has(b.status) && localDate(b.starts_at, tz) === date && new Date(b.ends_at).getTime() > at)
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
}

/** One of your own reminders on a day. */
export interface DayReminder {
  id: string;
  /** As it may be shown or spoken. */
  title: string;
  /** Epoch ms. */
  at: number;
}

/** Does it come on this day? */
export const remindsOn = (r: Reminder, date: string): boolean => r.enabled && (r.on_date ? r.on_date === date : r.weekdays.includes(weekdayOf(date)));

/** Your own reminders on `date` that are still to come at `from`, in order; not the ones that tell the plan. */
export function remindersOn(state: Pick<AppState, 'reminders' | 'profile'>, date: string, from: Date | number = 0): DayReminder[] {
  const { profile } = state;
  return state.reminders
    .filter((r) => r.about === 'note' && remindsOn(r, date))
    .map((r) => ({ id: r.id, title: shownReminder(r, profile), at: localToUtc(`${date}T${hhmm(r.at_time)}`, profile.timezone).getTime() }))
    .filter((r) => r.at > new Date(from).getTime())
    .sort((a, b) => a.at - b.at);
}

export interface Gap {
  from: Date;
  to: Date;
  /** It goes on until the day ends. */
  last: boolean;
}

/** What is free on a day, in pieces of half an hour or more, outside the quiet hours and not before `now`. */
export function freeGaps(state: Pick<AppState, 'blocks' | 'profile'>, date: string, now: Date | number, atLeast = 30): Gap[] {
  const { timezone: tz, quiet_start, quiet_end } = state.profile;
  const [wake, sleep] = [hhmm(quiet_end), hhmm(quiet_start)];
  const start = Math.max(localToUtc(`${date}T${wake}`, tz).getTime(), new Date(now).getTime());
  const end = localToUtc(`${sleep > wake ? date : addDays(date, 1)}T${sleep}`, tz).getTime();
  const busy = state.blocks
    .filter((b) => LIVE.has(b.status))
    .map((b) => ({ from: new Date(b.starts_at).getTime(), to: new Date(b.ends_at).getTime() }))
    .filter((b) => b.to > start && b.from < end)
    .sort((a, b) => a.from - b.from);
  const gaps: Gap[] = [];
  let at = start;
  for (const b of [...busy, { from: end, to: end }]) {
    if (b.from - at >= atLeast * 60_000) gaps.push({ from: new Date(at), to: new Date(b.from), last: b.from === end });
    at = Math.max(at, b.to);
  }
  return gaps;
}

export interface DayInFull {
  date: string;
  items: Block[];
  /** Your own ones still to come. */
  reminders: DayReminder[];
  gaps: Gap[];
}

/** Each day from `from` to `until`, with what is and was on it, and what is still free. */
export function dayLines(state: Pick<AppState, 'blocks' | 'reminders' | 'profile'>, from: string, until: string, now: Date): DayInFull[] {
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const days: DayInFull[] = [];
  for (let date = from; date <= until && days.length < 31; date = addDays(date, 1)) {
    days.push({
      date,
      items: state.blocks
        .filter((b) => b.status !== 'cancelled' && localDate(b.starts_at, tz) === date)
        .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()),
      reminders: remindersOn(state, date, now),
      gaps: date >= today ? freeGaps(state, date, now) : [],
    });
  }
  return days;
}

export interface Room {
  /** What is planned at this moment. */
  here: Block | null;
  /** What comes after it. */
  next: Block | null;
  /** Minutes until then (0 when something is planned now). */
  free: number;
}

/** The time there is right now. */
export function roomNow(state: Pick<AppState, 'blocks'>, now: Date): Room {
  const at = now.getTime();
  const ahead = state.blocks
    .filter((b) => LIVE.has(b.status) && new Date(b.ends_at).getTime() > at)
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
  const here = ahead.find((b) => new Date(b.starts_at).getTime() <= at) ?? null;
  const next = ahead.find((b) => new Date(b.starts_at).getTime() > at) ?? null;
  return { here, next, free: here ? 0 : next ? Math.floor((new Date(next.starts_at).getTime() - at) / 60_000) : 24 * 60 };
}

export interface DayToTell {
  date: string;
  today: boolean;
  items: Block[];
  reminders: DayReminder[];
}

/** What is on a day and still to come at `from`. */
export const wholeDay = (state: Pick<AppState, 'blocks' | 'reminders' | 'profile'>, date: string, from: Date | number = 0) => ({
  items: agenda(state, date, from),
  reminders: remindersOn(state, date, from),
});

/** The day worth telling at `at`: what is left of today, or tomorrow once today is over. */
export function dayToTell(state: Pick<AppState, 'blocks' | 'reminders' | 'profile'>, at: Date | number): DayToTell {
  const tz = state.profile.timezone;
  const date = localDate(at, tz);
  const left = wholeDay(state, date, at);
  if (left.items.length || left.reminders.length || localMinutes(at, tz) < 17 * 60) return { date, today: true, ...left };
  const next = addDays(date, 1);
  return { date: next, today: false, ...wholeDay(state, next) };
}

/** The day a call tells: the one it was asked for while that is ahead, else the one worth telling now. */
export function dayOfCall(state: Pick<AppState, 'blocks' | 'reminders' | 'profile'>, asked: string | undefined, at: Date | number): DayToTell {
  if (!asked || asked <= localDate(at, state.profile.timezone)) return dayToTell(state, at);
  return { date: asked, today: false, ...wholeDay(state, asked) };
}

/** Both with their times and titles, in the order of the day. */
export const inOrder = (day: Pick<DayToTell, 'items' | 'reminders'>, profile: Pick<Profile, 'hide_titles' | 'language'>): { at: number; title: string }[] =>
  [...day.items.map((b) => ({ at: new Date(b.starts_at).getTime(), title: shownTitle(b, profile) })), ...day.reminders].sort((a, b) => a.at - b.at);

/** The title as it may be shown or spoken ("Hide titles" in Settings). */
export function shownTitle(block: Pick<Block, 'title' | 'kind'>, profile: Pick<Profile, 'hide_titles' | 'language'>): string {
  if (!profile.hide_titles) return block.title;
  if (block.kind === 'session') return 'Focus session';
  return profile.language === 'ur-Latn' ? 'Aap ka agla kaam' : 'Your next commitment';
}

/** The same for a reminder of your own. */
export const shownReminder = (r: Pick<Reminder, 'title'>, profile: Pick<Profile, 'hide_titles' | 'language'>): string =>
  !profile.hide_titles ? r.title : profile.language === 'ur-Latn' ? 'Aap ka reminder' : 'Your reminder';

/** The minutes that count for a block: its own, then its goal's or series', then the usual ones (0: off). */
export function alertTimes(state: Pick<AppState, 'goals' | 'commitments' | 'profile'>, block: Block): { lead: number; call: number } {
  const { profile } = state;
  const series = block.goal_id
    ? state.goals.find((g) => g.id === block.goal_id)?.rule
    : state.commitments.find((c) => c.id === block.commitment_id);
  return {
    lead: block.lead_min ?? series?.lead_min ?? profile.default_lead_min,
    call: block.call_lead_min ?? series?.call_lead_min ?? profile.default_call_min,
  };
}

/**
 * When a reminder of your own comes, in minutes before its time. The notification: 0 is none
 * before it. The call: 0 is at its time, null is no call. One that tells the plan does so at
 * its time, because that is the time you wanted to hear it.
 */
export function reminderTimes(
  r: Pick<Reminder, 'about' | 'mode' | 'lead_min' | 'call_lead_min'>,
  profile: Pick<Profile, 'default_lead_min' | 'default_call_min' | 'call_for'>,
): { lead: number; call: number | null } {
  const plan = r.about === 'schedule';
  const usual = profile.call_for === 'all' && profile.default_call_min > 0 ? profile.default_call_min : null;
  return {
    lead: r.lead_min ?? (plan ? 0 : profile.default_lead_min),
    call: r.mode === 'call' ? (r.call_lead_min ?? (plan ? 0 : usual)) : null,
  };
}

/** Does this kind of thing ring at all? */
export const callsFor = (profile: Pick<Profile, 'call_for'>, block: Pick<Block, 'kind'>): boolean =>
  profile.call_for === 'all' || (profile.call_for === 'focus' && block.kind === 'session');
