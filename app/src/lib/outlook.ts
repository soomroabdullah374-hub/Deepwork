// Where a goal is heading: how many sessions are left, whether the pace of its milestones is
// enough for the deadline, and what would help if it is not.

import { milestonesDone, sessionsBetween } from './model';
import { addDays, dayLabel, daysBetween, lengthLabel, localDate, shortDate } from './time';
import type { AppState, Goal } from './types';

/** Sessions are booked this many days ahead, today included. */
const BOOKED_DAYS = 14;
/** A pace says something after a week. */
const PACE_DAYS = 7;

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What is booked for the next two weeks (moved, added and removed sessions included), then the rhythm. */
export function sessionsLeft(state: Pick<AppState, 'blocks' | 'profile'>, goal: Goal, now: Date): number {
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const lastBooked = addDays(today, BOOKED_DAYS - 1);
  const booked = state.blocks.filter((b) => {
    const day = localDate(b.starts_at, tz);
    return b.goal_id === goal.id && b.status === 'planned' && new Date(b.ends_at) > now && day <= lastBooked && day <= goal.deadline;
  }).length;
  const dayBefore = goal.start_date ? addDays(goal.start_date, -1) : today;
  const from = dayBefore > lastBooked ? dayBefore : lastBooked;
  return booked + (goal.rule && goal.deadline > from ? sessionsBetween(goal.rule.weekdays, from, goal.deadline) : 0);
}

export interface Outlook {
  tone: 'good' | 'warn' | 'plain';
  title: string;
  text: string;
  /** What would help. */
  go?: 'session' | 'edit' | 'finish' | 'resume';
}

export function outlook(state: Pick<AppState, 'blocks' | 'profile'>, goal: Goal, now: Date): Outlook {
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const all = goal.milestones.length;
  const done = milestonesDone(goal);
  const left = all - done;

  if (goal.status === 'done') {
    const text = goal.sessions_done ? `${many(goal.sessions_done, 'session')} and ${lengthLabel(goal.minutes_done)} of deep work went into it.` : 'Well done.';
    return { tone: 'good', title: 'Finished', text };
  }
  if (goal.status === 'paused') return { tone: 'plain', title: 'Paused', text: 'Nothing is booked for this goal. Resume it, and its sessions are back.', go: 'resume' };
  if (all && !left) return { tone: 'good', title: 'Every milestone is done', text: 'Finish the goal, or add what comes next to its plan.', go: 'finish' };
  if (goal.deadline < today) {
    const open = left ? `, and ${left} of ${many(all, 'milestone')} ${left === 1 ? 'is' : 'are'} left` : '';
    return { tone: 'warn', title: 'The deadline has passed', text: `It was ${many(daysBetween(goal.deadline, today), 'day')} ago${open}. Pick a new one, or finish the goal.`, go: 'edit' };
  }

  const sessions = sessionsLeft(state, goal, now);
  if (goal.start_date && goal.start_date > today) {
    return { tone: 'plain', title: `Starts ${dayLabel(goal.start_date)}`, text: `${many(sessions, 'session')} until the deadline.` };
  }

  const created = localDate(goal.created_at, tz);
  const running = daysBetween(goal.start_date && goal.start_date > created ? goal.start_date : created, today);
  if (done && running >= PACE_DAYS) {
    const last = addDays(today, Math.ceil((left * running) / done));
    const spare = daysBetween(last, goal.deadline);
    const at = `At this pace the last milestone is done around ${shortDate(last)},`;
    if (spare === 0) return { tone: 'good', title: 'On track', text: `${at} right on the deadline.` };
    if (spare > 0) return { tone: 'good', title: 'On track', text: `${at} ${many(spare, 'day')} before the deadline.` };
    return { tone: 'warn', title: 'Behind', text: `${at} ${many(-spare, 'day')} after the deadline. One more session a week, or a later deadline, would help.`, go: 'session' };
  }

  const title = sessions ? `${many(sessions, 'session')} left` : 'No session left';
  if (!all) return { tone: 'plain', title, text: `Until ${shortDate(goal.deadline)}. Milestones would show whether you are on track.` };
  if (sessions < left) return { tone: 'warn', title, text: `That is little for ${many(left, 'milestone')}. Add sessions, or move the deadline.`, go: 'session' };
  return { tone: 'plain', title, text: `About ${Math.floor(sessions / left)} for each milestone.` };
}
