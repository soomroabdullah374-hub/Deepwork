// Free times of the next days for one session, one a day, each with a reason in a few words.
// Pure: the state already holds everything on the calendar and the quiet hours.

import type { AppState, Block } from './state.ts';
import { occupies } from './state.ts';
import { addDays, addMinutes, hhmm, localDate, localTime, localToUtc, partOfDay } from './time.ts';

const STEP = 30;
const MOST = 5;

export interface SuggestedSlot {
  starts_at: string;
  ends_at: string;
  reason: string;
  /** The usual time, shown struck through: something is there. */
  taken?: { title: string };
}

export interface Wanted {
  minutes: number;
  /** Local "HH:MM" at which it usually starts. */
  usual: string;
  /** Today and the days after it, at most two weeks. */
  days: number;
  /** The block that is moved: it does not stand in its own way. */
  ignore?: string;
  /** Local dates that come last, because they already have a session of this goal. */
  busy?: Set<string>;
}

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function suggestSlots(state: Pick<AppState, 'blocks' | 'profile'>, now: Date, want: Wanted): SuggestedSlot[] {
  const { minutes, usual, days, ignore, busy } = want;
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const blocks = state.blocks.filter((b) => occupies(b) && b.id !== ignore);
  const clash = (start: Date) => {
    const end = addMinutes(start, minutes);
    return blocks.find((b) => new Date(b.starts_at) < end && start < new Date(b.ends_at));
  };
  const [sleep, wake] = [hhmm(state.profile.quiet_start), hhmm(state.profile.quiet_end)].map(toMinutes);
  const quiet = (from: number) =>
    sleep !== wake && [-1, 0, 1].some((day) => {
      const start = day * 1440 + sleep;
      return from < start + ((wake - sleep + 1440) % 1440) && start < from + minutes;
    });

  /** Free starts of a day on the half hour, the nearest to the usual time first (of two, the later one). */
  const freeOn = (date: string): Date[] =>
    Array.from({ length: 1440 / STEP }, (_, i) => i * STEP)
      .filter((from) => !quiet(from))
      .sort((a, b) => Math.abs(a - toMinutes(usual)) - Math.abs(b - toMinutes(usual)) || b - a)
      .map((from) => localToUtc(`${date}T${String(Math.floor(from / 60)).padStart(2, '0')}:${String(from % 60).padStart(2, '0')}`, tz))
      .filter((start) => start > now && !clash(start));

  const slot = (start: Date, reason: string, taken?: Block): SuggestedSlot => ({
    starts_at: start.toISOString(),
    ends_at: addMinutes(start, minutes).toISOString(),
    reason,
    ...(taken ? { taken: { title: taken.title } } : {}),
  });

  const why = (start: Date): string => {
    const items = blocks.filter((b) => localDate(b.starts_at, tz) === localDate(start, tz));
    if (!items.length) return 'Whole day is free';
    const before = items
      .filter((b) => new Date(b.ends_at) <= start && start.getTime() - new Date(b.ends_at).getTime() <= 90 * 60_000)
      .sort((a, b) => b.ends_at.localeCompare(a.ends_at))[0];
    if (before) return `Free after ${before.kind === 'commitment' ? 'your ' : ''}${before.title}`;
    const part = partOfDay(localTime(start, tz));
    return items.some((b) => partOfDay(localTime(b.starts_at, tz)) === part) ? 'Free' : `${part[0].toUpperCase()}${part.slice(1)} is open`;
  };

  const look = (dates: string[]): SuggestedSlot[] => {
    const out: SuggestedSlot[] = [];
    for (const date of dates) {
      if (out.length >= MOST) break;
      const start = localToUtc(`${date}T${usual}`, tz);
      const inTheWay = clash(start);
      if (start > now && !inTheWay) {
        out.push(slot(start, why(start)));
        continue;
      }
      const other = freeOn(date)[0];
      if (!other) continue;
      if (start > now && inTheWay && !out.length) out.push(slot(start, `Already ${inTheWay.title}`, inTheWay));
      out.push(slot(other, why(other)));
    }
    return out;
  };

  const dates = Array.from({ length: days }, (_, i) => addDays(today, i));
  const open = look(dates.filter((d) => !busy?.has(d)));
  return open.some((s) => !s.taken) ? open : look(dates);
}
