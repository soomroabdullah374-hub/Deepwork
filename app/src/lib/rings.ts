// When this phone reminds and rings, as the screens tell it. Read from the same plan the
// phone gets, so a time shown here is a time that is really set.

import { ringHistory } from '../../modules/deepwork-call';
import { reminderTimes, shownReminder } from './agenda';
import { clock, clock24, clockAt } from './clock';
import { onBreak } from './focus';
import { timeBefore } from './model';
import { type AlarmKind, heard, type PhoneAlarm, planPhone, willRing } from './plan';
import { phonePrefs } from './prefs';
import { lengthLabel } from './time';
import type { AppState, Profile, Reminder } from './types';

export interface Ring {
  id: string;
  at: number;
  call: boolean;
  label: string;
  /** Comes only if it has not started by then. */
  maybe?: boolean;
  /** The thing on the calendar it is about. */
  block_id?: string;
  /** Or the reminder of your own, with its name and time. */
  reminder_id?: string;
  title?: string;
  starts_at?: number;
}

const NOTE = 'Notification';
const NOW = "It's time";

const LABELS: Partial<Record<AlarmKind, string>> = {
  lead: NOTE,
  start: NOW,
  missed: "Asks, if it hasn't started",
  end: "Time's up",
  paused: 'Asks if the break is over',
  daily_call: 'Daily call with your schedule',
  briefing: 'Morning note',
  evening: 'Evening review',
  deadline: 'Deadline',
  refresh: 'Asks you to open DeepWork',
  test: 'Test',
};

function label(a: PhoneAlarm, plan: boolean): string {
  if (a.kind === 'custom_call' && plan) return 'Calls with your schedule';
  if (a.kind === 'custom') return plan ? 'Sends your schedule' : a.starts_at && a.at < a.starts_at ? NOTE : NOW;
  if (a.kind === 'call' || a.kind === 'custom_call') return a.unless_answered ? 'Call, if you missed the notification' : 'Call';
  return LABELS[a.kind] ?? '';
}

/** Everything still to come, in order. */
export function ringsAhead(state: AppState, now: Date): Ring[] {
  const { ringOnSilent, callTwice } = phonePrefs();
  const { alarms } = planPhone(state, now, { h24: clock24(), ringOnSilent, callTwice, paused: onBreak() });
  return willRing(alarms, heard(ringHistory()))
    .filter((a) => a.mode !== 'silent')
    .map((a) => {
      const own = state.reminders.find((r) => r.id === a.reminder_id);
      const about = own ? { reminder_id: own.id, title: shownReminder(own, state.profile), starts_at: a.starts_at } : { block_id: a.block_id };
      return { id: a.id, at: a.at, call: a.mode === 'call', label: label(a, own?.about === 'schedule'), maybe: a.kind === 'missed' || undefined, ...about };
    });
}

/** "Notification 7:30 PM, call 7:45 PM": what this phone still does before something begins. */
export function stillBefore(rings: Ring[], start: number, tz: string): string {
  const ahead = rings.filter((r) => !r.maybe && r.at < start);
  const line = [ahead.find((r) => !r.call), ahead.find((r) => r.call)]
    .filter((r) => r !== undefined)
    .sort((a, b) => a.at - b.at)
    .map((r) => `${r.call ? 'call' : 'notification'} ${clockAt(r.at, tz)}`)
    .join(', ');
  return line && line[0].toUpperCase() + line.slice(1);
}

/** In the order it happens. `lead`, `call`: minutes before; a call at 0 is at the time itself, null is none. */
function tell(start: string, lead: number, call: number | null, missed: boolean, when: string): string {
  const at = (minutes: number) => clock(timeBefore(start, minutes));
  const before = [
    ...(lead ? [{ minutes: lead, text: `notification at ${at(lead)}` }] : []),
    ...(call ? [{ minutes: call, text: `call at ${at(call)}${missed && lead > call ? ' if you missed it' : ''}` }] : []),
  ].sort((a, b) => b.minutes - a.minutes);
  if (!before.length) return `${call === null ? NOTE : 'Call'} at ${at(0)}${when}.`;
  const line = before.map((x) => x.text).join(', ');
  return `${line[0].toUpperCase()}${line.slice(1)}, and ${call === 0 ? 'a call' : '“It’s time”'} at ${at(0)}.`;
}

type Alerting = Pick<Profile, 'call_mode' | 'notifications_enabled'>;
const OFF = 'Notifications and calls are off in Settings, so nothing comes.';

/**
 * "Notification at 7:30 PM, call at 7:45 PM, and “It’s time” at 8:00 PM."
 * `rings`: calls come for this kind of thing. `soon`: it starts once, in so many minutes.
 */
export function alertLine(start: string, times: { lead: number; call: number }, profile: Alerting, { rings = true, soon = Infinity } = {}): string {
  if (!profile.notifications_enabled) return OFF;
  // too late for the call before it: the phone rings when it starts
  const call = times.call && rings ? (times.call < soon ? times.call : 0) : null;
  return tell(start, times.lead < soon ? times.lead : 0, call, profile.call_mode === 'missed', ', when it starts');
}

/** The same for a reminder of your own; its call can be at the time itself. */
export function reminderLine(time: string, times: { lead: number; call: number | null }, profile: Alerting, soon = Infinity): string {
  if (!profile.notifications_enabled) return OFF;
  const call = times.call !== null && times.call >= soon ? 0 : times.call;
  return tell(time, times.lead < soon ? times.lead : 0, call, profile.call_mode === 'missed', '');
}

/** "Notification 30 min before, call 15 min before" */
export function reminderAlerts(r: Reminder, profile: Profile): string {
  const { lead, call } = reminderTimes(r, profile);
  if (r.about === 'schedule') return call === null ? 'Sends you your schedule' : 'Calls and tells you your schedule';
  const parts = [
    ...(lead ? [{ minutes: lead, text: `notification ${lengthLabel(lead)} before` }] : []),
    ...(call ? [{ minutes: call, text: `call ${lengthLabel(call)} before` }] : []),
  ].sort((a, b) => b.minutes - a.minutes).map((x) => x.text);
  if (call === 0) parts.push('call at its time');
  const line = parts.length ? parts.join(', ') : 'notification at its time';
  return line[0].toUpperCase() + line.slice(1);
}
