// What this phone needs so reminders and calls really come: Android's own switches, and those
// the maker added (Vivo and others close apps they don't know). Also what happened to the last
// reminders and calls, in plain words. Pure; modules/deepwork-call reads the phone.

import type { PhoneChecks, RingEntry, SettingPage } from '../../modules/deepwork-call';

export interface SetupStep {
  id: string;
  /** The page of the phone's settings that opens for it. */
  page: SettingPage;
  title: string;
  why: string;
  /** What to do on the page that opens, or where to find it. */
  how: string;
  /** `ask`: the phone does not tell; the person says it is done. */
  state: 'ok' | 'todo' | 'ask';
  /** Without it reminders or calls may not come at all. */
  must: boolean;
}

type Maker = PhoneChecks['maker'];
type MakerStep = Pick<SetupStep, 'title' | 'why' | 'how'> & { id: SettingPage };

const LOCK_SCREEN = { id: 'lock_screen', title: 'Show calls on the lock screen', why: 'So the call fills the screen when your phone is locked.' } as const;
const POPUPS = { id: 'popups', title: 'Let the call screen open by itself', why: 'So a call opens while you use other apps or the screen is off.' } as const;
const AUTOSTART = { id: 'autostart', title: 'Autostart', why: 'So your notifications and calls are set again after a restart and when the phone has cleared its memory.' } as const;
const POWER = { id: 'background_power', title: 'Run in the background', why: 'So the phone does not stop DeepWork to save battery, above all at night.' } as const;

const MAKER_STEPS: Partial<Record<Maker, MakerStep[]>> = {
  vivo: [
    { ...LOCK_SCREEN, how: 'Turn on “Display on lock screen”.' },
    { ...POPUPS, how: 'Turn on “Background pop-ups” (also called “Display pop-up windows while running in background”).' },
    { ...AUTOSTART, how: 'Turn on DeepWork in the list. If another page opens: Settings › Apps › Special app access › Autostart, or i Manager › App manager › Autostart manager.' },
    { ...POWER, how: 'Choose DeepWork, then “Don’t restrict background power usage”. If another page opens: Settings › Battery › Background power consumption management.' },
  ],
  xiaomi: [
    { ...LOCK_SCREEN, how: 'Under Other permissions, allow “Show on Lock screen”.' },
    { ...POPUPS, how: 'Under Other permissions, allow “Display pop-up windows while running in the background”.' },
    { ...AUTOSTART, how: 'Turn on DeepWork in the list.' },
  ],
  oppo: [{ ...AUTOSTART, how: 'Turn on “Allow auto launch” for DeepWork.' }],
  huawei: [{ ...AUTOSTART, how: 'Turn off “Manage automatically” for DeepWork and leave all three switches on.' }],
  samsung: [{ ...POWER, how: 'Under Background usage limits, add DeepWork to “Never sleeping apps”.' }],
};

export function setupSteps(checks: PhoneChecks, ticked: string[], extra: { urduVoice: boolean | null }): SetupStep[] {
  const steps: SetupStep[] = [];
  const add = (ok: boolean | null, { page, ...step }: MakerStep & { page?: SettingPage }, must = true, id: string = step.id) =>
    steps.push({ ...step, id, page: page ?? step.id, must, state: ok === null ? (ticked.includes(id) ? 'ok' : 'ask') : ok ? 'ok' : 'todo' });

  add(checks.notifications, {
    id: 'notifications', title: 'Allow notifications', why: 'Without it no notification shows and no call rings.', how: 'Turn on “Show notifications”.',
  });
  // only when someone switched them down
  if (checks.reminders_channel !== 'ok') {
    add(false, { id: 'reminders_channel', title: 'Notifications make no sound', why: 'Your phone shows them quietly.', how: 'Choose sound and pop on screen for “Reminders”.' });
  }
  if (checks.calls_channel !== 'ok') {
    add(false, { id: 'calls_channel', title: 'Calls stay hidden', why: 'Your phone does not let calls appear on screen.', how: 'Choose sound and pop on screen for “Calls”.' });
  }
  add(checks.microphone, {
    id: 'app', title: 'Allow the microphone', why: 'So you can answer a call by talking.', how: 'Under Permissions › Microphone, choose “Allow only while using the app”.',
  }, false, 'microphone');
  if (!checks.exact_alarms) {
    add(false, { id: 'exact_alarms', title: 'Allow alarms on time', why: 'Without it Android may bring notifications and calls up to an hour late.', how: 'Turn on “Allow setting alarms and reminders”.' });
  }
  add(checks.battery, {
    id: 'battery', title: 'No battery limit', why: 'So the phone does not hold back your calls while it sleeps.', how: 'Choose “Allow”.',
  });
  if (checks.restricted) {
    add(false, { id: 'app', title: 'Background use is blocked', why: 'Your phone set DeepWork to “Restricted”.', how: 'Under Battery, choose “Unrestricted”.' });
  }
  if (!checks.full_screen) {
    add(false, { id: 'full_screen', title: 'Allow full-screen calls', why: 'So a call lights up the locked screen.', how: 'Turn on the switch for DeepWork.' });
  }
  for (const step of MAKER_STEPS[checks.maker] ?? []) {
    const known = step.id === 'lock_screen' ? checks.lock_screen : step.id === 'popups' ? checks.popups : undefined;
    add(known ?? null, step);
  }
  if (checks.own_updates !== undefined) {
    add(checks.own_updates, {
      id: 'own_updates', title: 'Updates by themselves', why: 'So a new version of DeepWork comes at night on Wi-Fi, without a question.',
      how: 'Turn on “Allow from this source”.',
    }, false);
  }
  if (extra.urduVoice !== null) {
    add(extra.urduVoice, {
      id: 'voice', title: 'Urdu voice', why: 'Your phone has no Urdu voice yet, so calls in Roman Urdu sound foreign.',
      how: 'Choose “Speech Services by Google”, then Install voice data › Urdu (Pakistan).',
    }, false);
  }
  return steps;
}

/** Things that would keep it quiet right now, though everything is set up. */
export function phoneHints(checks: PhoneChecks, ringOnSilent: boolean): { id: 'silent' | 'volume' | 'do_not_disturb'; text: string; page: SettingPage }[] {
  const hints: ReturnType<typeof phoneHints> = [];
  if (!ringOnSilent && checks.ringer !== 'normal') {
    hints.push({ id: 'silent', page: 'sound', text: checks.ringer === 'silent' ? 'Your phone is on silent: calls light up without a sound.' : 'Your phone is on vibrate: calls vibrate without a ringtone.' });
  } else if (!ringOnSilent && checks.ring_volume === 0) {
    hints.push({ id: 'volume', page: 'sound', text: 'Your ringtone volume is at zero: calls come without a sound.' });
  }
  if (checks.do_not_disturb) hints.push({ id: 'do_not_disturb', page: 'do_not_disturb', text: 'Do not disturb is on: notifications and calls may stay silent.' });
  return hints;
}

// ----- what happened

export interface RingStory {
  id: string;
  title: string;
  mode: RingEntry['mode'];
  kind: RingEntry['kind'];
  due: number;
  events: string[];
  tone: 'ok' | 'warn' | 'muted';
}

const PRESSED: Record<string, string> = {
  ok: 'You said OK', again: 'You asked for it again in 10 min', snooze: 'You moved it 10 min', skip: 'You skipped it', done: 'You marked it done',
  extend: 'You added 10 min', decline: 'You declined',
};

/** `repeat`: it asked for attention before. */
function describe(e: RingEntry, repeat: boolean): { text: string; tone: RingStory['tone'] } | null {
  const note = e.note ?? '';
  const late = /(\d+) min late/.exec(note)?.[1];
  switch (e.what) {
    case 'shown':
      return late ? { text: `Shown ${late} min late`, tone: 'warn' } : { text: repeat ? 'Shown again' : 'Shown', tone: 'ok' };
    case 'hidden':
      return { text: 'Not shown: notifications are off', tone: 'warn' };
    case 'rang': {
      const how = note.includes('phone on vibrate') ? ', vibrating only (phone on vibrate)'
        : note.includes('phone on silent') ? ', without sound (phone on silent)'
          : note.includes('ring volume at zero') ? ', without sound (volume at zero)' : '';
      return { text: `Rang${repeat ? ' again' : ''}${late ? ` ${late} min late` : ''}${how}`, tone: late ? 'warn' : 'ok' };
    }
    case 'answered':
      return { text: 'You answered', tone: 'ok' };
    case 'declined':
      return { text: 'You declined', tone: 'muted' };
    case 'missed':
      return { text: 'Not answered', tone: 'muted' };
    case 'later':
      return { text: 'You asked for 10 more min', tone: 'ok' };
    case 'failed':
      return { text: 'The call screen did not open', tone: 'warn' };
    case 'no_screen':
      return { text: 'Your phone kept the call screen back', tone: 'warn' };
    case 'busy':
      return { text: 'You were on another call', tone: 'muted' };
    case 'together':
      return { text: 'Waited for another call to end', tone: 'ok' };
    case 'pressed':
      return note === 'decline' ? null : { text: PRESSED[note] ?? 'You answered it', tone: 'ok' };
    case 'opened':
      return { text: 'You opened it', tone: 'ok' };
    case 'not_needed':
      // the call at the start only stands in for one that did not ring
      return note === 'called' ? null : { text: 'No call needed: you had seen the notification', tone: 'ok' };
    case 'late':
      return { text: 'Your phone held it back until it was over', tone: 'warn' };
    case 'phone_off':
      return { text: 'The phone was switched off', tone: 'muted' };
    case 'blocked':
      return { text: 'Your phone had stopped DeepWork', tone: 'warn' };
    default:
      return null; // synced, ended
  }
}

/** One entry per reminder or call with everything that happened to it, newest first. */
export function ringStories(entries: RingEntry[]): RingStory[] {
  const stories = new Map<string, RingStory>();
  for (const e of entries) {
    if (e.mode === 'silent' || e.kind === 'sync') continue;
    const id = e.id.split('#')[0]; // a repeat belongs to the first one
    const story: RingStory = stories.get(id) ?? { id, title: e.title, mode: e.mode, kind: e.kind, due: e.due, events: [], tone: 'muted' };
    const told = describe(e, e.id !== id && story.events.some((x) => /^(Rang|Shown)/.test(x)));
    stories.set(id, story);
    if (!told || story.events.at(-1) === told.text) continue;
    story.events.push(told.text);
    if (told.tone === 'warn' || (told.tone === 'ok' && story.tone === 'muted')) story.tone = told.tone;
  }
  return [...stories.values()].filter((s) => s.events.length).sort((a, b) => b.due - a.due);
}

/** How many of the calls the phone remembers were answered, and since when it remembers. */
export function callsAnswered(entries: RingEntry[]): { calls: number; answered: number; since: number } | null {
  const calls = new Map<string, { answered: boolean; due: number }>();
  for (const e of entries) {
    if (e.mode !== 'call' || e.kind === 'test' || (e.what !== 'rang' && e.what !== 'answered')) continue;
    const id = e.id.split('#')[0]; // the second ring is the same call
    const call = calls.get(id) ?? { answered: false, due: e.due };
    calls.set(id, { ...call, answered: call.answered || e.what === 'answered' });
  }
  const all = [...calls.values()];
  if (!all.length) return null;
  return { calls: all.length, answered: all.filter((c) => c.answered).length, since: Math.min(...all.map((c) => c.due)) };
}

export interface RingTrouble {
  /** The phone stopped DeepWork, notifications were off, or the call screen may not open by itself. */
  kind: 'stopped' | 'hidden' | 'no_screen';
  times: number;
}

/** Trouble of the last three days that a setting on this phone would fix, or null. */
export function ringTrouble(entries: RingEntry[], now: number): RingTrouble | null {
  const recent = entries.filter((e) => e.when > now - 3 * 24 * 3_600_000 && e.mode !== 'silent');
  const count = (...what: RingEntry['what'][]) => new Set(recent.filter((e) => what.includes(e.what)).map((e) => e.id.split('#')[0])).size;
  const stopped = count('blocked', 'late');
  if (stopped) return { kind: 'stopped', times: stopped };
  const hidden = count('hidden');
  if (hidden) return { kind: 'hidden', times: hidden };
  // only as long as it was so at the last call on a dark phone: a test call that opens clears it
  const last = recent.filter((e) => e.what === 'rang' && e.note?.includes('screen off')).at(-1);
  return last && recent.some((e) => e.id === last.id && e.what === 'no_screen') ? { kind: 'no_screen', times: count('no_screen') } : null;
}

/** What to say about it: on Today, and with what to do on the setup screen. */
export function troubleText({ kind, times }: RingTrouble): { short: string; text: string; how: string } {
  const often = times === 1 ? 'once' : `${times} times`;
  switch (kind) {
    case 'stopped':
      return {
        short: `Your phone held back ${times === 1 ? 'a notification' : `${times} notifications`}`,
        text: `Your phone held DeepWork back ${often} in the last three days.`,
        how: 'Autostart and the battery switches are the usual reason. Go through them once more.',
      };
    case 'hidden':
      return {
        short: `${times === 1 ? 'A notification' : `${times} notifications`} could not be shown`,
        text: `${times === 1 ? 'One notification' : `${times} notifications`} could not be shown in the last three days.`,
        how: 'Notifications were off. Check them below.',
      };
    case 'no_screen':
      return {
        short: 'Your phone keeps the call screen back',
        text: 'DeepWork rang, but your phone did not let the call fill the locked screen.',
        how: 'Turn on “Display on lock screen” and background pop-ups for DeepWork, then lock the phone and try a test call.',
      };
  }
}
