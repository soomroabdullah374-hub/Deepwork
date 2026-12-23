// What the phone does by itself for the next two weeks: every reminder, every call, the
// morning and evening notes. Pure and tested; modules/deepwork-call carries it out, with the
// app closed and without internet, so every word on screen is written here.
//
// Everything on the calendar and every reminder of your own gets a notification (30 minutes
// before), a call (15 minutes before) and "It's time". Those times come from the item itself,
// else from its goal or series, else from Settings. They always come; quiet hours only hold
// back follow-ups and deadline notes until they are over.

import { alertTimes, callsFor, dayOfCall, dayToTell, type DayToTell, inOrder, remindsOn, reminderTimes, shownReminder, shownTitle, wholeDay } from './agenda';
import { addDays, clockLabel, dayLabel, lengthLabel, localDate, localMinutes, localTime, localToUtc, rangeLabel, timeToMinutes } from './time';
import type { AppState, Block, Profile } from './types';

export { alertTimes, reminderTimes } from './agenda';

export type AlarmKind =
  | 'lead' | 'start' | 'missed' | 'end' | 'paused' | 'call' // about something on the calendar
  | 'custom' | 'custom_call' // your own reminders
  | 'daily_call' | 'briefing' | 'evening' | 'deadline' // the day, the goals
  | 'sync' | 'refresh' | 'update' // the app itself
  | 'test';

export interface AlarmButton {
  id: string;
  label: string;
  /** Opens the app here; without it the phone handles the button by itself. */
  url?: string;
}

/** One thing the phone does at a set time (Alarm.kt reads it; the call screen gets it back). */
export interface PhoneAlarm {
  id: string;
  kind: AlarmKind;
  mode: 'notify' | 'call' | 'silent';
  /** When, epoch ms. */
  at: number;
  /** Of no use after this. */
  until: number;
  title: string;
  body: string;
  url: string;
  /** Alarms about the same thing: answering one answers them all. */
  group: string;
  buttons: AlarmButton[];
  /** What `{in}` in the texts counts down to. */
  starts_at?: number;
  /** The words when it comes after that: put off, or a call that was missed before. */
  title_now?: string;
  body_now?: string;
  /** Set as an alarm clock, which Android never holds back. */
  strong?: boolean;
  /** Silent when something of its group was already answered. */
  unless_answered?: boolean;
  /** Silent when a call of its group has already rung. */
  unless_called?: boolean;
  /** A note without a sound that insists. */
  quiet?: boolean;
  /** What a call is about. */
  about?: 'block' | 'day' | 'note' | 'test';
  block_id?: string;
  reminder_id?: string;
  /** The day a call tells, "2026-10-26". */
  date?: string;
}

export interface PhoneOptions {
  /** The phone shows 20:00 rather than 8:00 PM. */
  h24: boolean;
  ringOnSilent: boolean;
  callTwice: boolean;
  /** The running session that is on a break, and since when. */
  paused?: { block_id: string; since: number } | null;
  /** A new version of the app that is worth a note, some time after `from` (lib/update.ts). */
  update?: { code: number; version: string; from: number } | null;
}

type Words = Record<
  | 'h' | 'h1' | 'min' | 'calling' | 'answer' | 'decline' | 'later' | 'connecting' | 'hang_up' | 'missed' | 'missed_again' | 'busy'
  | 'call_back' | 'ok' | 'snoozed' | 'reminding' | 'skipped' | 'done' | 'extended' | 'finish' | 'extend',
  string
>;

export interface PhonePlan {
  alarms: PhoneAlarm[];
  /** Everything that still counts: notes and repeats about anything else go away. */
  groups: string[];
  settings: { ring_on_silent: boolean; call_twice: boolean; words: Words };
}

/** The words the phone puts on its own buttons and notes. */
export const PHONE_WORDS: Record<Profile['language'], Words> = {
  en: {
    h: 'h', h1: 'h', min: 'min',
    calling: 'DeepWork is calling', answer: 'Answer', decline: 'Decline', later: 'Remind me in 10 min',
    connecting: 'Connecting…', hang_up: 'Hang up',
    missed: 'Missed call from DeepWork', missed_again: "I'll call again in 5 minutes.", busy: 'You were on another call.',
    call_back: 'Call back', ok: 'OK',
    snoozed: 'Moved to {time}', reminding: "I'll remind you again at {time}", skipped: 'Skipped', done: 'Marked as done',
    extended: '10 more minutes, until {time}', finish: 'Finish', extend: '+10 min',
  },
  'ur-Latn': {
    h: 'ghante', h1: 'ghanta', min: 'minute',
    calling: 'DeepWork ki call', answer: 'Uthayein', decline: 'Kaat dein', later: '10 minute baad yaad dilayein',
    connecting: 'Mil rahi hai…', hang_up: 'Band karein',
    missed: 'DeepWork ki missed call', missed_again: '5 minute mein dobara call aayegi.', busy: 'Aap doosri call par thay.',
    call_back: 'Call karein', ok: 'Theek hai',
    snoozed: 'Ab {time} par hai', reminding: '{time} par dobara yaad dilaya jayega', skipped: 'Aaj ke liye chhor diya', done: 'Mukammal ho gaya',
    extended: '10 minute aur, {time} tak', finish: 'Khatam', extend: '+10 min',
  },
};

const TEXTS = {
  en: {
    ready: "I'm ready", again: 'In 10 min', snooze: '10 min later', skip: 'Not today', start: 'Start now', move: 'Move it',
    done: 'Done', extend: '10 more min', ok: 'OK', open: 'Open',
    leadTitle: (name: string) => `${name} in {in}`,
    getReady: 'Time to get ready.',
    nextStep: (step: string) => `Next step: ${step}`,
    startTitle: (name: string) => `It's time: ${name}`,
    startBody: (range: string) => `${range}. Start now, or move it 10 minutes.`,
    callBody: (time: string) => `${time}, in {in}`,
    callNow: (range: string) => `It's time, ${range}`,
    missedTitle: (name: string) => `${name} hasn't started`,
    missedBody: (time: string) => `It was planned for ${time}. Move it to another time?`,
    endTitle: (name: string) => `Time's up: ${name}`,
    endBody: 'Finish here, or keep going for 10 more minutes?',
    pausedTitle: (name: string) => `Still on a break? ${name}`,
    pausedBody: (time: string) => `Paused since ${time}. The time left is waiting for you.`,
    goOn: 'Continue',
    customSoon: (time: string) => `At ${time}.`,
    customBody: (time: string) => `You asked to be reminded at ${time}.`,
    day: { today: 'today', tomorrow: 'tomorrow' }, onDay: (date: string) => `on ${date}`,
    dayTitle: (day: string) => `Your plan for ${day}`,
    count: (n: number, day: string, first: string) => `${n} thing${n === 1 ? '' : 's'} ${day}, first at ${first}`,
    emptyToday: 'Nothing planned for the rest of today.',
    empty: (day: string) => `Nothing planned for ${day}.`,
    more: (n: number) => `and ${n} more`,
    morning: (name: string) => (name ? `Good morning, ${name}` : 'Good morning'),
    eveningTitle: (done: number, of: number) => `${done} of ${of} session${of === 1 ? '' : 's'} done today`,
    eveningNone: 'Your day tomorrow',
    deepWork: (length: string) => `${length} of deep work.`,
    tomorrow: (list: string) => `Tomorrow: ${list}`,
    tomorrowEmpty: 'Nothing planned for tomorrow yet.',
    yourGoal: 'Your goal',
    due: (goal: string, days: number) => `${goal} is due ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}`,
    steps: (done: number, of: number, sessions: number) => `${of ? `${done} of ${of} steps done` : 'No steps yet'}${sessions ? `, ${sessions} session${sessions === 1 ? '' : 's'} booked until then` : ''}.`,
    refreshTitle: 'Please open DeepWork once',
    refreshBody: 'Your notifications and calls are only planned until tomorrow. Opening the app plans the next two weeks.',
    updateTitle: (version: string) => `DeepWork ${version} is ready`,
    updateBody: 'Tap to update. Your plan, reminders and calls stay as they are.',
    length: { h: 'h', min: 'min' },
  },
  'ur-Latn': {
    ready: 'Main tayyar hoon', again: '10 minute baad', snooze: '10 minute baad', skip: 'Aaj nahi', start: 'Shuru karein', move: 'Waqt badlein',
    done: 'Ho gaya', extend: '10 minute aur', ok: 'Theek hai', open: 'Kholein',
    leadTitle: (name: string) => `${name} {in} mein`,
    getReady: 'Tayyar ho jaiye.',
    nextStep: (step: string) => `Agla qadam: ${step}`,
    startTitle: (name: string) => `${name} ka waqt ho gaya`,
    startBody: (range: string) => `${range}. Abhi shuru karein, ya 10 minute baad.`,
    callBody: (time: string) => `${time}, {in} mein`,
    callNow: (range: string) => `Waqt ho gaya, ${range}`,
    missedTitle: (name: string) => `${name} abhi shuru nahi hua`,
    missedBody: (time: string) => `Yeh ${time} par tha. Kisi aur waqt par rakh dein?`,
    endTitle: (name: string) => `Waqt poora hua: ${name}`,
    endBody: 'Yahin khatam karein, ya 10 minute aur?',
    pausedTitle: (name: string) => `Abhi tak break par? ${name}`,
    pausedBody: (time: string) => `${time} se ruka hua hai. Baqi waqt aap ka intezar kar raha hai.`,
    goOn: 'Jari rakhein',
    customSoon: (time: string) => `${time} par.`,
    customBody: (time: string) => `Aap ne ${time} par yaad dilane ko kaha tha.`,
    day: { today: 'Aaj', tomorrow: 'Kal' }, onDay: (date: string) => `${date} ko`,
    dayTitle: (day: string) => `${day} ka plan`,
    count: (n: number, day: string, first: string) => `${day} ${n} kaam, pehla ${first} par`,
    emptyToday: 'Aaj ab kuch nahi hai.',
    empty: (day: string) => `${day} ke liye kuch nahi hai.`,
    more: (n: number) => `aur ${n} mazeed`,
    morning: (name: string) => (name ? `Subah bakhair, ${name}` : 'Subah bakhair'),
    eveningTitle: (done: number, of: number) => `Aaj ${of} mein se ${done} session mukammal`,
    eveningNone: 'Kal ka din',
    deepWork: (length: string) => `${length} deep work.`,
    tomorrow: (list: string) => `Kal: ${list}`,
    tomorrowEmpty: 'Kal ke liye abhi kuch nahi.',
    yourGoal: 'Aap ka goal',
    due: (goal: string, days: number) => (days === 0 ? `${goal}: aaj aakhri din hai` : days === 1 ? `${goal}: kal aakhri din hai` : `${goal}: ${days} din baqi`),
    steps: (done: number, of: number, sessions: number) => `${of ? `${of} mein se ${done} qadam mukammal` : 'Abhi koi qadam nahi'}${sessions ? `, tab tak ${sessions} session` : ''}.`,
    refreshTitle: 'DeepWork ek dafa kholein',
    refreshBody: 'Aap ke reminders sirf kal tak ke hain. App kholne se agle do hafte set ho jayenge.',
    updateTitle: (version: string) => `DeepWork ${version} aa gaya hai`,
    updateBody: 'Update karne ke liye tap karein. Aap ka plan, reminders aur calls waise hi rahenge.',
    length: { h: 'ghante', h1: 'ghanta', min: 'minute' },
  },
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The generator books two weeks ahead, so the phone is set two weeks ahead. */
const DAYS = 14;
const LISTED = 6;
/** A break this long may be a forgotten one. */
const LONG_BREAK = 15 * MIN;

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';

/** Minutes from `at` until quiet hours end (0: not in quiet hours). */
export function quietLeft(at: number, tz: string, quietStart: string, quietEnd: string): number {
  const from = timeToMinutes(quietStart);
  const to = timeToMinutes(quietEnd);
  const m = localMinutes(at, tz);
  const inside = from === to ? false : from < to ? m >= from && m < to : m >= from || m < to;
  return inside ? (to - m + 1440) % 1440 : 0;
}

/** What a call says it is about when it tells a day; `at` is when it comes. */
function dayWords(state: AppState, day: DayToTell, at: Date | number, h24: boolean): Pick<PhoneAlarm, 'title' | 'body'> {
  const { profile } = state;
  const t = TEXTS[profile.language] ?? TEXTS.en;
  const date = dayLabel(day.date);
  const near = day.today ? t.day.today : day.date === addDays(localDate(at, profile.timezone), 1) ? t.day.tomorrow : null;
  const things = inOrder(day, profile);
  return {
    title: t.dayTitle(near ?? date),
    body: things.length
      ? t.count(things.length, near ?? t.onDay(date), clockLabel(localTime(things[0].at, profile.timezone), h24))
      : day.today ? t.emptyToday : t.empty(near ?? date),
  };
}

/** The call for "Call me": it tells what is left of today, or `date`. */
export function callForDay(state: AppState, now: Date, h24: boolean, date?: string): PhoneAlarm {
  const at = now.getTime();
  const day = dayOfCall(state, date, now);
  return {
    id: `now-${at}`, kind: 'daily_call', mode: 'call', at, until: at + 10 * MIN, group: '', buttons: [], strong: true, url: 'deepwork://today',
    about: 'day', date: day.date, ...dayWords(state, day, now, h24),
  };
}

export function planPhone(state: AppState, now: Date, options: PhoneOptions): PhonePlan {
  const p = state.profile;
  const settings = { ring_on_silent: options.ringOnSilent, call_twice: options.callTwice, words: PHONE_WORDS[p.language] ?? PHONE_WORDS.en };
  if (!p.notifications_enabled) return { alarms: [], groups: [], settings };

  const tz = p.timezone;
  const t = TEXTS[p.language] ?? TEXTS.en;
  const from = now.getTime();
  const horizon = from + DAYS * DAY;
  const today = localDate(now, tz);
  const at = (date: string, time: string) => localToUtc(`${date}T${time.slice(0, 5)}`, tz).getTime();
  const clock = (time: number | string) => clockLabel(localTime(time, tz), options.h24);
  const afterQuiet = (time: number) => time + quietLeft(time, tz, p.quiet_start, p.quiet_end) * MIN;
  const button = (id: string, label: string, url?: string): AlarmButton => (url ? { id, label, url } : { id, label });

  const all: PhoneAlarm[] = [];
  const add = (alarm: Omit<PhoneAlarm, 'mode' | 'buttons'> & Partial<Pick<PhoneAlarm, 'mode' | 'buttons'>>) =>
    all.push({ mode: 'notify', buttons: [], ...alarm });
  // what still counts although its alarms are past
  const keep = new Set<string>(['day']);

  // ----- the calendar
  const block = (b: Block) => {
    const start = new Date(b.starts_at).getTime();
    const end = new Date(b.ends_at).getTime();
    const session = b.kind === 'session';
    const name = shownTitle(b, p);
    const range = rangeLabel(localTime(start, tz), localTime(end, tz), options.h24);
    const url = `deepwork://item/${b.id}`;
    const timer = `deepwork://focus/${b.id}`;

    if (b.status === 'in_progress') {
      if (!session) return;
      // a break has a group of its own: its note goes when the session goes on
      const paused = options.paused?.block_id === b.id;
      const group = `${b.id}@${paused ? 'break' : 'run'}`;
      keep.add(group);
      if (paused && options.paused) {
        // its end moves with the break, so nothing is over yet
        const { since } = options.paused;
        add({
          id: `paused:${b.id}:${Math.round(since / MIN)}`, kind: 'paused', at: since + LONG_BREAK, until: since + 3 * HOUR, group, block_id: b.id, strong: true,
          url: timer, title: t.pausedTitle(name), body: t.pausedBody(clock(since)), starts_at: since,
          buttons: [button('go', t.goOn, `${timer}?go=1`), button('done', t.done)],
        });
        return;
      }
      add({
        id: `end:${b.id}:${end / MIN}`, kind: 'end', at: end, until: end + 3 * HOUR, group, block_id: b.id, strong: true,
        url: `${timer}?finish=1`, title: t.endTitle(name), body: t.endBody, starts_at: end,
        buttons: [button('done', t.done), button('extend', t.extend)],
      });
      return;
    }

    const group = `${b.id}@${Math.round(start / MIN)}`;
    const about = { group, block_id: b.id, starts_at: start };
    // a missed session's note waits for you; a class's note goes when the class is over
    if (session ? start > from - DAY : end > from) keep.add(group);
    const followUp = () => {
      const missed = afterQuiet(Math.min(end, start + 30 * MIN));
      add({
        ...about, id: `missed:${group}`, kind: 'missed', at: missed, until: missed + 6 * HOUR, url: `deepwork://move/${b.id}`,
        title: t.missedTitle(name), body: t.missedBody(clock(start)),
        buttons: [button('move', t.move, `deepwork://move/${b.id}`), button('done', t.done), button('skip', t.skip)],
      });
    };
    if (b.status === 'missed') {
      // held back by quiet hours, it may still be to come
      if (session) followUp();
      return;
    }

    const { lead, call } = alertTimes(state, b);
    const later = session ? button('snooze', t.snooze) : null;
    if (lead > 0) {
      const goal = state.goals.find((g) => g.id === b.goal_id);
      const step = goal?.milestones.find((m) => !m.done_at)?.title;
      const note = state.commitments.find((c) => c.id === b.commitment_id)?.note;
      const hint = p.hide_titles ? t.getReady : b.note || (step ? t.nextStep(step) : note || t.getReady);
      add({
        ...about, id: `lead:${group}:${lead}`, kind: 'lead', at: start - lead * MIN, until: start, strong: true, url,
        title: t.leadTitle(name), title_now: t.startTitle(name), body: `${range} · ${hint}`,
        buttons: [
          button('ok', session ? t.ready : t.ok),
          // with a quarter of an hour or less, "again in 10 minutes" would come too late
          ...(lead > 15 ? [button('again', t.again)] : later ? [later] : []),
          ...(session ? [button('skip', t.skip)] : []),
        ],
      });
    }
    if (call > 0 && callsFor(p, b)) {
      const ring = { ...about, kind: 'call', mode: 'call', about: 'block', strong: true, unless_answered: p.call_mode !== 'always', url, title: name } as const;
      add({ ...ring, id: `call:${group}:${call}`, at: start - call * MIN, until: start, body: t.callBody(clock(start)), body_now: t.callNow(range) });
      // added or moved too late for that one, or the phone was off: no item starts without a call
      add({ ...ring, id: `call:${group}:0`, at: start, until: Math.min(end, start + 30 * MIN), unless_called: true, body: t.callNow(range) });
    }
    add({
      ...about, id: `start:${group}`, kind: 'start', at: start, until: end, strong: true, url,
      title: t.startTitle(name), body: session ? t.startBody(range) : range,
      buttons: session ? [button('start', t.start, `${timer}?start=1`), later!, button('skip', t.skip)] : [button('ok', t.ok)],
    });
    if (session) followUp();
  };
  const open = new Set<Block['status']>(['planned', 'snoozed', 'in_progress', 'missed']);
  for (const b of state.blocks) if (open.has(b.status) && new Date(b.starts_at).getTime() < horizon) block(b);

  // ----- texts about a whole day
  const list = (day: Pick<DayToTell, 'items' | 'reminders'>, separator: string) => {
    const things = inOrder(day, p);
    const lines = things.slice(0, LISTED).map((x) => `${clock(x.at)}${separator === '\n' ? '  ' : ' '}${x.title}`);
    if (things.length > LISTED) lines.push(t.more(things.length - LISTED));
    return lines.join(separator);
  };
  const dayCall = (time: number) => {
    const day = dayToTell(state, time);
    return { about: 'day' as const, date: day.date, ...dayWords(state, day, time, options.h24) };
  };

  for (let i = -1; i <= DAYS; i++) {
    const date = addDays(today, i);

    // ----- your own reminders
    for (const r of state.reminders) {
      if (!remindsOn(r, date)) continue;
      const time = at(date, r.at_time);
      const { lead, call } = reminderTimes(r, p);
      const group = `custom:${r.id}@${Math.round(time / MIN)}`;
      const title = shownReminder(r, p);
      const about = { group, reminder_id: r.id, strong: true, starts_at: time, url: 'deepwork://today' };
      const ring = { ...about, kind: 'custom_call', mode: 'call', unless_answered: p.call_mode !== 'always' } as const;
      if (time > from - DAY) keep.add(group);

      if (r.about === 'schedule') {
        if (call === null) {
          const day = dayToTell(state, time);
          const { title: heading, body } = dayWords(state, day, time, options.h24);
          add({
            ...about, id: `start:${group}`, kind: 'custom', at: time, until: time + 12 * HOUR, buttons: [button('ok', t.ok), button('again', t.again)],
            title: heading, body: list(day, '\n') || body,
          });
        } else {
          add({ ...ring, id: `call:${group}:0`, at: time, until: time + 2 * HOUR, unless_answered: false, ...dayCall(time) });
        }
        continue;
      }

      if (lead > 0) {
        add({
          ...about, id: `lead:${group}:${lead}`, kind: 'custom', at: time - lead * MIN, until: time,
          title: t.leadTitle(title), title_now: t.startTitle(title), body: t.customSoon(clock(time)), body_now: t.customBody(clock(time)),
          buttons: [button('ok', t.ok), ...(lead > 15 ? [button('again', t.again)] : []), button('done', t.done)],
        });
      }
      if (call) {
        add({
          ...ring, id: `call:${group}:${call}`, at: time - call * MIN, until: time, about: 'note',
          title, body: t.callBody(clock(time)), body_now: t.customBody(clock(time)),
        });
      }
      if (call !== null) {
        add({
          ...ring, id: `call:${group}:0`, at: time, until: time + 2 * HOUR, about: 'note', title, body: t.customBody(clock(time)),
          ...(call ? { unless_called: true } : {}),
        });
      }
      add({
        ...about, id: `start:${group}`, kind: 'custom', at: time, until: time + 12 * HOUR, title: t.startTitle(title), body: t.customBody(clock(time)),
        buttons: [button('done', t.done), button('again', t.again)],
      });
    }

    // ----- the day: a note in the morning, a call that tells it, a look back in the evening
    if (p.briefing_at) {
      const time = at(date, p.briefing_at);
      const day = list(dayToTell(state, time), '\n');
      if (day) {
        add({
          id: `briefing:${date}`, kind: 'briefing', group: 'day', quiet: true, at: time, until: time + 4 * HOUR, url: 'deepwork://today',
          title: t.morning(p.hide_titles ? '' : firstName(p.display_name)), body: day,
        });
      }
    }
    if (p.daily_call_at) {
      const time = at(date, p.daily_call_at);
      if (inOrder(dayToTell(state, time), p).length) {
        const group = `daily@${date}`;
        add({
          id: `daily:${time / MIN}`, kind: 'daily_call', mode: 'call', group, at: time, until: time + 2 * HOUR, strong: true,
          unless_answered: false, url: 'deepwork://today', ...dayCall(time),
        });
        if (time > from - DAY) keep.add(group);
      }
    }
    if (p.evening_at) {
      const time = at(date, p.evening_at);
      const sessions = state.blocks.filter(
        (b) => b.kind === 'session' && b.status !== 'cancelled' && localDate(b.starts_at, tz) === date && new Date(b.starts_at).getTime() < time,
      );
      const done = sessions.filter((b) => b.status === 'done');
      const minutes = done.reduce((sum, b) => sum + (b.minutes_done ?? 0), 0);
      const tomorrow = list(wholeDay(state, addDays(date, 1)), ', ');
      if (sessions.length || tomorrow) {
        add({
          id: `evening:${date}`, kind: 'evening', group: 'day', quiet: true, at: time, until: time + 3 * HOUR, url: 'deepwork://today',
          title: sessions.length ? t.eveningTitle(done.length, sessions.length) : t.eveningNone,
          body: [minutes ? t.deepWork(lengthLabel(minutes, t.length)) : '', tomorrow ? t.tomorrow(tomorrow) : t.tomorrowEmpty].filter(Boolean).join('\n'),
        });
      }
    }

    // ----- a quiet sync before the day starts, not at the same minute on every phone
    const early = 3 * 60 + 30 + ([...p.user_id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 9973, 7) % 120);
    const sync = at(date, `${String(Math.floor(early / 60)).padStart(2, '0')}:${String(early % 60).padStart(2, '0')}`);
    add({ id: `sync:${date}`, kind: 'sync', mode: 'silent', group: '', at: sync, until: sync + DAY, url: 'deepwork://today', title: '', body: '' });
  }

  // ----- deadlines
  for (const g of state.goals) {
    if (g.status !== 'active') continue;
    for (const days of [7, 3, 1, 0]) {
      const date = addDays(g.deadline, -days);
      if (date < today) continue;
      const time = afterQuiet(at(date, '09:00'));
      const until = at(addDays(g.deadline, 1), '00:00');
      const booked = state.blocks.filter((b) => b.goal_id === g.id && open.has(b.status) && b.status !== 'missed' && new Date(b.starts_at).getTime() > time && new Date(b.starts_at).getTime() < until).length;
      const group = `deadline:${g.id}`;
      add({
        id: `deadline:${g.id}:${date}:${days}`, kind: 'deadline', group, quiet: true, at: time, until: time + 12 * HOUR, url: `deepwork://goal/${g.id}`,
        title: t.due(p.hide_titles ? t.yourGoal : g.title, days),
        body: t.steps(g.milestones.filter((m) => m.done_at).length, g.milestones.length, booked),
        buttons: [button('open', t.open, `deepwork://goal/${g.id}`)],
      });
      keep.add(group);
    }
  }

  // ----- a new version of the app: said once, at ten in the morning
  if (options.update) {
    const { code, version, from: since } = options.update;
    const day = localDate(since, tz);
    const ten = at(day, '10:00');
    const time = afterQuiet(ten > since ? ten : at(addDays(day, 1), '10:00'));
    add({
      id: `update:${code}`, kind: 'update', group: 'update', quiet: true, at: time, until: time + 10 * HOUR, url: 'deepwork://update',
      title: t.updateTitle(version), body: t.updateBody, buttons: [button('open', t.open, 'deepwork://update')],
    });
    keep.add('update');
  }

  // ----- it could not sync for two weeks: nothing is planned after this
  const last = at(addDays(today, DAYS - 1), '18:00');
  add({
    id: `refresh:${localDate(last, tz)}`, kind: 'refresh', group: 'refresh', at: last, until: last + DAY, url: 'deepwork://today',
    title: t.refreshTitle, body: t.refreshBody,
  });

  const alarms = all.filter((a) => a.at > from && a.at <= horizon).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  for (const a of alarms) if (a.group) keep.add(a.group);
  return { alarms, groups: [...keep], settings };
}

export interface Heard {
  /** The groups the phone has already called about. */
  called: ReadonlySet<string>;
  /** Reminders of your own you are done with ("Done" on a note or a call). */
  finished: ReadonlySet<string>;
}

/** What the phone's log says about the groups of alarms. */
export function heard(log: { id: string; what: string; note?: string }[]): Heard {
  const groups = (of: (e: { what: string; note?: string }) => boolean, id: RegExp) => new Set(log.flatMap((e) => (of(e) ? (id.exec(e.id)?.[1] ?? []) : [])));
  return {
    called: groups((e) => e.what === 'rang', /^call:(.+):\d+(?:#.*)?$/),
    finished: groups((e) => e.what === 'pressed' && e.note === 'done', /^\w+:(custom:[^:#]+)/),
  };
}

/**
 * What really comes: nothing about what you are done with, and without the calls that only
 * stand by (the one at the start of something comes when no call about it has rung).
 */
export function willRing(alarms: PhoneAlarm[], { called, finished }: Heard): PhoneAlarm[] {
  const ahead = new Set(alarms.filter((a) => a.mode === 'call' && !a.unless_called).map((a) => a.group));
  return alarms.filter((a) => !finished.has(a.group) && (!a.unless_called || (!ahead.has(a.group) && !called.has(a.group))));
}
