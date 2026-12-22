// What is on a day, as the reminders, the calls and the screens tell it. Pure functions.

import type { AppState, Block, Profile } from './types';
import { addDays, localDate, localMinutes } from './time';

const LIVE = new Set<Block['status']>(['planned', 'snoozed', 'in_progress']);

/** Everything on `date` that is planned or running and not over at `from`, in order. */
export function agenda(state: Pick<AppState, 'blocks' | 'profile'>, date: string, from: Date | number = 0): Block[] {
  const tz = state.profile.timezone;
  const at = new Date(from).getTime();
  return state.blocks
    .filter((b) => LIVE.has(b.status) && localDate(b.starts_at, tz) === date && new Date(b.ends_at).getTime() > at)
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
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
