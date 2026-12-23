// What becomes of a plan on the assistant's screens: its heading, the line once it is saved,
// where to look at it, when the phone rings for it, and how "start now" begins.

import type { Href } from 'expo-router';
import { roomNow } from './agenda';
import { saves } from './conversation';
import type { Ring } from './rings';
import type { ActionType, ApplyResult, AppState, AssistantAction, AssistantPlan, Block } from './types';

/** The cards on the screen: what gets saved, questions, and what they asked to see or do. */
export const cardsOf = (plan: AssistantPlan): AssistantAction[] => plan.actions.filter((a) => a.type !== 'none');

/** Changes that are or may still be saved. */
export const changesOf = (plan: AssistantPlan): AssistantAction[] => plan.actions.filter((a) => saves(a) && a.status !== 'invalid');

/** Something on it still waits for a yes or an answer. */
export const isOpen = (plan: AssistantPlan): boolean => changesOf(plan).length > 0 || plan.actions.some((a) => a.status === 'needs_answer');

export function heading(plan: AssistantPlan): string {
  const cards = cardsOf(plan);
  const changes = changesOf(plan).length;
  if (changes) return `I found ${changes} change${changes === 1 ? '' : 's'}`;
  const questions = cards.filter((a) => a.status === 'needs_answer').length;
  if (questions) return questions === 1 ? 'One question first' : `${questions} questions first`;
  const has = (type: ActionType) => cards.some((a) => a.type === type && a.status === 'info');
  if (has('call_now')) return 'Calling you now';
  if (has('start_now')) return 'Starting now';
  if (has('show_schedule')) return 'Here is your plan';
  return cards.length ? 'Nothing to change' : 'Here’s what I found';
}

const CALENDAR: ActionType[] = ['add_commitment', 'add_session', 'move_session', 'cancel_session', 'delete_commitment', 'update_rule'];

/** "Call me at 5": the phone rings then, not before it. */
export const callsThen = (a: AssistantAction): boolean =>
  a.type === 'add_reminder' && a.mode === 'call' && (a.about === 'schedule' || a.call_lead_min === 0);

function reminderTitle(applied: AssistantAction[]): string {
  if (applied.every(callsThen)) return 'Done. I’ll call you.';
  if (applied.every((a) => a.mode === 'notify')) return 'Done. I’ll notify you.';
  return applied.every((a) => a.mode === 'call') ? 'Done. I’ll notify you, then call you.' : 'Done. I’ll remind you.';
}

export function savedTitle(applied: AssistantAction[]): string {
  const only = (...types: ActionType[]) => applied.length > 0 && applied.every((a) => types.includes(a.type));
  if (only(...CALENDAR)) return 'Done. Your week still has no overlaps.';
  if (only('add_goal')) return `Done. Your goal${applied.length === 1 ? ' is' : 's are'} set, and the sessions are booked.`;
  if (only('add_reminder')) return reminderTitle(applied);
  if (only('delete_reminder')) return 'Done. That won’t ring again.';
  if (only('daily_call')) return applied.some((a) => a.local_start_time) ? 'Done. I’ll call you every day.' : 'Done. No more daily call.';
  if (only('set_alerts')) return 'Done. Your phone follows the new times.';
  return 'Done. Everything is saved.';
}

type Saved = ApplyResult['applied'];

/** Where to look at what was saved. */
export function savedLink(applied: AssistantAction[], saved: Saved, dateOf: (at: string) => string): { label: string; href: Href } {
  const goal = applied.length === 1 && applied[0].type === 'add_goal' ? saved[0]?.id : null;
  if (goal) return { label: 'See the goal', href: `/goal/${goal}` };
  if (applied.length && applied.every((a) => a.type === 'add_reminder' || a.type === 'delete_reminder' || a.type === 'daily_call')) {
    return { label: 'See my reminders', href: '/reminders' };
  }
  const first = applied.find((a) => CALENDAR.includes(a.type) && (a.starts_at || a.local_date));
  const date = first && (first.starts_at ? dateOf(first.starts_at) : first.local_date);
  return { label: 'See my week', href: date ? { pathname: '/schedule', params: { date } } : '/schedule' };
}

/** The next times the phone rings for what was saved: for the first thing on the calendar, or the reminder. */
export function ringsFor(rings: Ring[], blocks: Block[], applied: AssistantAction[], saved: Saved): Ring[] {
  const ids = new Set(saved.flatMap((s) => (s.id ? [s.id] : [])));
  const everything = applied.some((a) => a.type === 'set_alerts' && !a.session_id && !a.goal_id && !a.commitment_id);
  const daily = applied.some((a) => a.type === 'daily_call' && a.local_start_time);
  const mine = (r: Ring): boolean => {
    if (r.id.startsWith('daily:')) return daily;
    if (r.reminder_id) return ids.has(r.reminder_id);
    if (!r.block_id) return false;
    const b = blocks.find((x) => x.id === r.block_id);
    return everything || Boolean(b && [b.id, b.goal_id, b.commitment_id].some((id) => id && ids.has(id)));
  };
  const first = rings.find(mine);
  if (!first) return [];
  if (first.block_id) return rings.filter((r) => r.block_id === first.block_id).slice(0, 3);
  return first.reminder_id ? rings.filter((r) => r.reminder_id === first.reminder_id && r.starts_at === first.starts_at) : [first];
}

export type Start =
  | { open: string } // the timer of a session that is planned
  | { minutes: number; goal_id?: string; title?: string } // a new one, from now
  | { ask: true }; // something is in the way: let them choose

/** "Start deep work": the session that is due, or a new one when it fits before the next thing. */
export function startNow(state: Pick<AppState, 'blocks' | 'goals'>, a: AssistantAction, now: Date): Start {
  if (a.session_id) return { open: a.session_id };
  const { here, free } = roomNow(state, now);
  if (here) return here.kind === 'session' && (!a.goal_id || here.goal_id === a.goal_id) ? { open: here.id } : { ask: true };
  const goal = state.goals.find((g) => g.id === a.goal_id);
  // no length said: the usual one, or what is left until the next thing
  const minutes = a.duration_min ?? Math.min(goal?.rule?.duration_min ?? 60, free);
  if (minutes < 5 || minutes > free) return { ask: true };
  return { minutes, ...(goal ? { goal_id: goal.id } : a.title ? { title: a.title.slice(0, 80) } : {}) };
}
