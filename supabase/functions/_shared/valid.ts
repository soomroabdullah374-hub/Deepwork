// What the app may send: each function checks one kind of input and gives back what goes to
// the database, or says in plain words what is wrong with it.

import type { DraftInput } from './assistant/draft.ts';
import { HttpError } from './http.ts';
import { hhmm } from './time.ts';

export function validTitle(title: unknown, min = 3, max = 80): string {
  const t = typeof title === 'string' ? title.trim() : '';
  if (t.length < min || t.length > max) throw new HttpError(400, 'invalid', `The title needs ${min} to ${max} characters.`);
  return t;
}

export function validDate(value: unknown, what: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, 'invalid', `${what} must be a date.`);
  }
  return value;
}

/** A goal's optional start date: sessions begin on it. Empty means right away. */
export function validStart(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : validDate(value, 'The start date');
}

/**
 * When to notify and call: minutes before, or null for the usual times from the settings. 0 is
 * not at all, except for the call of a reminder: that rings at its time. A time left out stays
 * as it is.
 */
export function validAlerts(body: Record<string, unknown>): { lead_min?: number | null; call_lead_min?: number | null } {
  const one = (value: unknown, what: string): number | null => {
    if (value === null) return null;
    const n = Number(value);
    if (!(Number.isInteger(n) && n >= 0 && n <= 240)) throw new HttpError(400, 'invalid', `${what} are 0 to 240 minutes before.`);
    return n;
  };
  return {
    ...(body.lead_min !== undefined ? { lead_min: one(body.lead_min, 'Notifications') } : {}),
    ...(body.call_lead_min !== undefined ? { call_lead_min: one(body.call_lead_min, 'Calls') } : {}),
  };
}

/** The days and the length of a goal's sessions. */
function validDays(rule: unknown): { weekdays: number[]; duration_min: number } {
  const r = (rule ?? {}) as Record<string, unknown>;
  const weekdays = Array.isArray(r.weekdays) ? r.weekdays.map(Number).filter((d) => d >= 0 && d <= 6) : [];
  if (weekdays.length === 0) throw new HttpError(400, 'invalid', 'Pick at least one day.');
  const duration = Number(r.duration_min);
  if (!(duration >= 10 && duration <= 480)) throw new HttpError(400, 'invalid', 'Sessions are 10 minutes to 8 hours.');
  return { weekdays, duration_min: duration };
}

/** A goal's rhythm: its days, the time of day and the length. */
export function validRule(rule: unknown): Record<string, unknown> {
  const { weekdays, duration_min } = validDays(rule);
  const r = rule as Record<string, unknown>;
  if (typeof r.start_time !== 'string' || !/^\d{1,2}:\d{2}/.test(r.start_time)) {
    throw new HttpError(400, 'invalid', 'Pick a start time.');
  }
  return { weekdays, start_time: hhmm(r.start_time), duration_min, ...validAlerts(r) };
}

/**
 * New goal, before it is saved: its steps are drafted to fit the days and the length of its
 * sessions. The time of day is picked after them.
 */
export function validDraft(body: Record<string, unknown>, today: string): DraftInput {
  return {
    title: validTitle(body.title),
    why: typeof body.why === 'string' ? body.why : null,
    start_date: validStart(body.start_date),
    deadline: validDate(body.deadline, 'The deadline'),
    ...(body.rule ? validDays(body.rule) : { weekdays: [1, 3, 5], duration_min: 60 }),
    today,
  };
}

export interface CommitmentInput {
  id?: string;
  title: string;
  weekdays: number[];
  start_time: string;
  duration_min: number;
  one_off_date: string | null;
  starts_on: string | null;
  note?: string | null;
  focus?: boolean;
  lead_min?: number | null;
  call_lead_min?: number | null;
}

export function validCommitment(body: Record<string, unknown>, needTitle = true): CommitmentInput {
  const weekdays = Array.isArray(body.weekdays) ? [...new Set(body.weekdays.map(Number))].filter((d) => d >= 0 && d <= 6) : [];
  const oneOff = body.one_off_date ? validDate(body.one_off_date, 'The date') : null;
  if (!oneOff && weekdays.length === 0) throw new HttpError(400, 'invalid', 'Pick at least one day.');
  if (typeof body.start_time !== 'string' || !/^\d{1,2}:\d{2}/.test(body.start_time)) {
    throw new HttpError(400, 'invalid', 'Pick a start time.');
  }
  const duration = Number(body.duration_min);
  if (!(duration >= 5 && duration <= 1440)) throw new HttpError(400, 'invalid', 'Commitments are 5 minutes to 24 hours.');
  return {
    title: needTitle ? validTitle(body.title, 1, 80) : String(body.title ?? '').trim(),
    weekdays: oneOff ? [] : weekdays,
    start_time: hhmm(body.start_time),
    duration_min: duration,
    one_off_date: oneOff,
    starts_on: body.starts_on ? validDate(body.starts_on, 'The start date') : null,
    // left out by an older app: kept as they are
    ...(body.note !== undefined ? { note: typeof body.note === 'string' ? body.note.trim().slice(0, 280) : null } : {}),
    ...(typeof body.focus === 'boolean' ? { focus: body.focus } : {}),
    ...validAlerts(body),
  };
}

export function validReminder(body: Record<string, unknown>): Record<string, unknown> {
  const weekdays = Array.isArray(body.weekdays) ? [...new Set(body.weekdays.map(Number))].filter((d) => d >= 0 && d <= 6) : [];
  const date = body.on_date ? validDate(body.on_date, 'The date') : null;
  if (!date && weekdays.length === 0) throw new HttpError(400, 'invalid', 'Pick a date or at least one day.');
  if (typeof body.at_time !== 'string' || !/^\d{1,2}:\d{2}/.test(body.at_time)) throw new HttpError(400, 'invalid', 'Pick a time.');
  return {
    title: validTitle(body.title, 1, 80),
    about: body.about === 'schedule' ? 'schedule' : 'note',
    mode: body.mode === 'notify' ? 'notify' : 'call',
    at_time: hhmm(body.at_time),
    on_date: date,
    weekdays: date ? [] : weekdays,
    ...validAlerts(body),
    ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
  };
}
