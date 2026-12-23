// When this phone reminds and rings, as the screens tell it. Read from the same plan the
// phone gets, so a time shown here is a time that is really set.

import { clock, clock24 } from './clock';
import { onBreak } from './focus';
import { timeBefore } from './model';
import { type AlarmKind, type PhoneAlarm, planPhone } from './plan';
import { phonePrefs } from './prefs';
import type { AppState, Profile } from './types';

export interface Ring {
  id: string;
  at: number;
  call: boolean;
  label: string;
  block_id?: string;
}

const LABELS: Record<AlarmKind, string> = {
  lead: 'Reminder',
  start: "It's time",
  missed: "Asks, if it hasn't started",
  end: "Time's up",
  paused: 'Asks if the break is over',
  call: 'Call',
  custom: 'Your reminder',
  custom_call: 'Call',
  daily_call: 'Daily call with your schedule',
  briefing: 'Morning note',
  evening: 'Evening review',
  deadline: 'Deadline',
  sync: '',
  refresh: 'Asks you to open DeepWork',
  test: 'Test',
};

function label(a: PhoneAlarm): string {
  if (a.kind === 'call') return a.unless_answered ? 'Call, if you missed the reminder' : 'Call';
  return a.kind === 'custom' || a.kind === 'custom_call' ? `${LABELS[a.kind]}: ${a.title}` : LABELS[a.kind];
}

/** Everything still to come, in order. */
export function ringsAhead(state: AppState, now: Date): Ring[] {
  const { ringOnSilent, callTwice } = phonePrefs();
  return planPhone(state, now, { h24: clock24(), ringOnSilent, callTwice, paused: onBreak() })
    .alarms.filter((a) => a.mode !== 'silent')
    .map((a) => ({ id: a.id, at: a.at, call: a.mode === 'call', label: label(a), block_id: a.block_id }));
}

/** "Reminders at 7:30 PM and 8:00 PM. A call at 7:50 PM if you miss the first one." */
export function alertLine(start: string, times: { lead: number; call: number }, profile: Pick<Profile, 'call_mode' | 'notifications_enabled'>, rings = true): string {
  if (!profile.notifications_enabled) return 'Reminders are off in Settings.';
  const first = times.lead > 0 ? `Reminders at ${clock(timeBefore(start, times.lead))} and ${clock(start)}.` : `A reminder at ${clock(start)}.`;
  if (!times.call || !rings) return first;
  const missed = profile.call_mode === 'missed' && times.lead > times.call ? ' if you miss the first one' : '';
  return `${first} A call at ${clock(timeBefore(start, times.call))}${missed}.`;
}
