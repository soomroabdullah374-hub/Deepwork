// What is on a day, as the reminders, the calls and the screens tell it. Pure functions.

import type { AppState, Block, Profile } from './types';
import { addDays, hhmm, localDate, localMinutes, localToUtc } from './time';

const LIVE = new Set<Block['status']>(['planned', 'snoozed', 'in_progress']);

/** Everything on `date` that is planned or running and not over at `from`, in order. */
export function agenda(state: Pick<AppState, 'blocks' | 'profile'>, date: string, from: Date | number = 0): Block[] {
  const tz = state.profile.timezone;
  const at = new Date(from).getTime();
  return state.blocks
    .filter((b) => LIVE.has(b.status) && localDate(b.starts_at, tz) === date && new Date(b.ends_at).getTime() > at)
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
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

export interface DayLines {
  date: string;
  items: Block[];
  gaps: Gap[];
}

/** Each day from `from` to `until`, with what is and was on it, and what is still free. */
export function dayLines(state: Pick<AppState, 'blocks' | 'profile'>, from: string, until: string, now: Date): DayLines[] {
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const days: DayLines[] = [];
  for (let date = from; date <= until && days.length < 31; date = addDays(date, 1)) {
    days.push({
      date,
      items: state.blocks
        .filter((b) => b.status !== 'cancelled' && localDate(b.starts_at, tz) === date)
        .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()),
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
}

/** The day worth telling at `at`: what is left of today, or tomorrow once today is over. */
export function dayToTell(state: Pick<AppState, 'blocks' | 'profile'>, at: Date | number): DayToTell {
  const tz = state.profile.timezone;
  const date = localDate(at, tz);
  const items = agenda(state, date, at);
  if (items.length || localMinutes(at, tz) < 17 * 60) return { date, today: true, items };
  const next = addDays(date, 1);
  return { date: next, today: false, items: agenda(state, next) };
}

/** The title as it may be shown or spoken ("Hide titles" in Settings). */
export function shownTitle(block: Pick<Block, 'title' | 'kind'>, profile: Pick<Profile, 'hide_titles' | 'language'>): string {
  if (!profile.hide_titles) return block.title;
  if (block.kind === 'session') return 'Focus session';
  return profile.language === 'ur-Latn' ? 'Aap ka agla kaam' : 'Your next commitment';
}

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

/** Does this kind of thing ring at all? */
export const callsFor = (profile: Pick<Profile, 'call_for'>, block: Pick<Block, 'kind'>): boolean =>
  profile.call_for === 'all' || (profile.call_for === 'focus' && block.kind === 'session');
