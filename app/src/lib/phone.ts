// The app's side of the phone engine (modules/deepwork-call): hands it the plan whenever
// something changed, and tells the server what is set, so it can nudge the phone if Android
// holds an alarm back.

import * as Device from 'expo-device';
import {
  clearPhone,
  hideFocus,
  installedVersion,
  type PhoneChecks,
  phoneAvailable,
  phoneChecks,
  pushToken,
  ringHistory,
  setPlan,
  showFocus,
} from '../../modules/deepwork-call';
import { shownTitle } from './agenda';
import { api } from './api';
import { clock24, clockAt } from './clock';
import { onBreak } from './focus';
import { type PhoneAlarm, type PhonePlan, planPhone } from './plan';
import { phonePrefs } from './prefs';
import { forgetSaved, readSaved, writeSaved } from './saved';
import type { AppState } from './types';
import { updateNote } from './update';

let set: PhonePlan | null = null;

/**
 * Time passing takes alarms off the list; that alone is no reason to set them all again. Something
 * that was deleted is, though its own times are past: the phone may be about to repeat it.
 */
function same(before: PhonePlan | null, next: PhonePlan, now: number): boolean {
  if (!before) return false;
  const ahead = before.alarms.filter((a) => a.at > now);
  return (
    ahead.length === next.alarms.length &&
    JSON.stringify([ahead, before.settings]) === JSON.stringify([next.alarms, next.settings]) &&
    next.groups.length === before.groups.length &&
    next.groups.every((g) => before.groups.includes(g))
  );
}

// The session in the notification shade; undefined: not known yet, one may be left from before.
let counting: string | null | undefined;

/** A countdown in the notification shade while a session runs. */
function showRunning({ blocks, profile }: AppState, now: Date): void {
  const paused = onBreak()?.block_id;
  const running = profile.notifications_enabled
    ? blocks.find((b) => b.kind === 'session' && b.status === 'in_progress' && b.id !== paused && new Date(b.ends_at) > now)
    : undefined;
  const title = running ? shownTitle(running, profile) : '';
  const key = running ? JSON.stringify([running.id, running.ends_at, title]) : null;
  if (key === counting) return;
  counting = key;
  if (!running) return hideFocus();
  const until = clockAt(running.ends_at, profile.timezone);
  showFocus({
    block_id: running.id,
    title,
    body: profile.language === 'ur-Latn' ? `${until} tak` : `Until ${until}`,
    ends_at: new Date(running.ends_at).getTime(),
  });
}

/** Sets every reminder and call for the next two weeks on the phone. */
export async function setPhone(state: AppState, now = new Date()): Promise<void> {
  if (!phoneAvailable) return;
  showRunning(state, now);
  const { ringOnSilent, callTwice } = phonePrefs();
  const plan = planPhone(state, now, { h24: clock24(), ringOnSilent, callTwice, paused: onBreak(), update: updateNote() });
  if (same(set, plan, now.getTime())) return;
  set = plan;
  try {
    await setPlan(plan);
  } catch (err) {
    set = null; // try again next time
    console.warn('could not set the reminders', err);
  }
}

export const forgetPhone = (): void => {
  set = null;
  counting = undefined;
  clearPhone();
};

// ----- what the server is told -----------------------------------------------------------------

interface Uploaded {
  /** "id@time" of every alarm it knows. */
  alarms?: string[];
  token?: string;
  phoneAt?: number;
  phoneKey?: string;
}

const HOUR = 3_600_000;
const mark = (a: PhoneAlarm) => `${a.id}@${a.at}`;

/** The parts of the checks that matter for ringing; volumes and counters change all the time. */
const steady = (c: PhoneChecks) => ({ ...c, ring_volume: c.ring_volume > 0, media_volume: c.media_volume > 0, started_at: 0, armed: 0, bucket: '' });

/** After a sync, so the server can be reached. Each part on its own: one failing holds up none. */
export async function reportPhone(now = Date.now()): Promise<void> {
  if (!phoneAvailable) return;
  const known = readSaved<Uploaded>('uploads') ?? {};
  const done = (patch: Uploaded) => writeSaved('uploads', Object.assign(known, patch));

  const alarms = (set?.alarms ?? []).filter((a) => a.mode !== 'silent' && a.at > now);
  const marks = alarms.map(mark);
  const before = (known.alarms ?? []).filter((m) => Number(m.slice(m.lastIndexOf('@') + 1)) > now);
  if (set && (!known.alarms || marks.join() !== before.join())) {
    await api
      .putAlarms(alarms.map((a) => ({ id: a.id, kind: a.mode === 'call' ? 'call' : 'notify', at: new Date(a.at).toISOString() })))
      .then(() => done({ alarms: marks }))
      .catch(() => undefined);
  }

  const token = await pushToken();
  if (token && token !== known.token) await api.registerDevice(token).then(() => done({ token })).catch(() => undefined);

  const checks = phoneChecks();
  const log = ringHistory().slice(-60);
  if (checks) {
    const phoneKey = JSON.stringify([steady(checks), log.at(-1)?.when ?? 0]);
    if (phoneKey !== known.phoneKey || now - (known.phoneAt ?? 0) > 12 * HOUR) {
      await api
        .putPhone({
          app_version: installedVersion()?.version ?? '',
          model: [Device.manufacturer, Device.modelName].filter(Boolean).join(' '),
          os_version: Device.osVersion ?? '',
          checks,
          log,
        })
        .then(() => done({ phoneKey, phoneAt: now }))
        .catch(() => undefined);
    }
  }
}

export const forgetUploads = (): void => forgetSaved('uploads');
