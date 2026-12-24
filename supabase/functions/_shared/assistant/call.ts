// The call. The phone rings (something is about to start, it is time for the daily plan, or a
// reminder they asked for) and says what it is about by itself. From then on this agent talks
// it through like a friend on the phone: Roman Urdu (or English), one or two short sentences a
// turn, and at most one action per turn, carried out right here, for anything on today's or
// tomorrow's plan: start, a little later, another time, skip, already done, add something, call
// again at a time, read out the plan, or any other change (through the assistant's planner).
// The app keeps the conversation and sends it back every turn, so the server stores nothing
// about the call.

import { z } from 'npm:zod@3.25.76';
import { config } from '../env.ts';
import { HttpError } from '../http.ts';
import type { Db } from '../db.ts';
import type { AppState, Block, Reminder } from '../state.ts';
import {
  addDays,
  daysBetween,
  hhmm,
  localDate,
  localStamp,
  localTime,
  localToUtc,
  minutesBetween,
  weekdayOf,
  WEEKDAYS_LONG,
  WEEKDAYS_SHORT,
} from '../time.ts';
import { strayUrdu, usualAnswer } from './answers.ts';
import { calendarLine, comingYear, dated, noDaySaid, otherDay } from './days.ts';
import { busyLine, COULD_NOT, movedLine, savedLine, takenLine } from './lines.ts';
import { type ChatMessage, chatJson, type ChatOptions } from './llm.ts';
import { fromStandIn, planWithLlm, promptContext } from './planner.ts';
import type { Question } from './questions.ts';
import { plain } from './quick.ts';
import { MUTATING_TYPES, type ResolvedAction, resolvePlan } from './resolve.ts';
import { inLanguage, titled } from './saying.ts';
import { forVoice, URDU_SCRIPT } from './script.ts';

export const CALL_ACTIONS = ['none', 'start', 'snooze', 'move', 'skip', 'done', 'add', 'remind', 'plan', 'change'] as const;
export type CallActionType = (typeof CALL_ACTIONS)[number];

export interface CallLine {
  who: 'agent' | 'user';
  text: string;
}

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });

export const CALL_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['heard', 'asked_date', 'asked_time', 'reply', 'reply_voice', 'action', 'end_call'],
  properties: {
    heard: { type: 'string' },
    asked_date: nullable({ type: 'string' }),
    asked_time: nullable({ type: 'string' }),
    reply: { type: 'string' },
    reply_voice: { type: 'string' },
    action: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'item', 'minutes', 'date', 'time', 'title', 'focus', 'request'],
      properties: {
        type: { type: 'string', enum: [...CALL_ACTIONS] },
        item: nullable({ type: 'integer' }),
        minutes: nullable({ type: 'integer' }),
        date: nullable({ type: 'string' }),
        time: nullable({ type: 'string' }),
        title: nullable({ type: 'string' }),
        focus: nullable({ type: 'boolean' }),
        request: nullable({ type: 'string' }),
      },
    },
    end_call: { type: 'boolean' },
  },
} as const;

const text = (max: number) => z.string().catch('').transform((s) => s.trim().slice(0, max));

const clock = z.string().regex(/^\d{1,2}:\d{2}/).transform((t) => t.padStart(5, '0').slice(0, 5));

export const CallReplySchema = z.object({
  heard: text(300).default(''),
  asked_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().catch(null),
  asked_time: clock.nullish().catch(null),
  reply: text(400),
  reply_voice: text(400).default(''),
  action: z
    .object({
      type: z.enum(CALL_ACTIONS).catch('none'),
      item: z.number().int().nullish().catch(null),
      minutes: z.number().int().nullish().catch(null),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().catch(null),
      time: clock.nullish().catch(null),
      title: z.string().transform((t) => titled(t.trim().slice(0, 80))).nullish().catch(null),
      focus: z.boolean().nullish().catch(null),
      request: z.string().nullish().catch(null),
    })
    .catch({ type: 'none', item: null, minutes: null, date: null, time: null, title: null, focus: null, request: null }),
  end_call: z.boolean().catch(false),
});
export type CallReply = z.infer<typeof CallReplySchema>;
export type CallAction = CallReply['action'];

/** What the phone rang for. */
export interface CallSubject {
  /** Something on the calendar, the plan of the day, a reminder in their own words, or a test. */
  about: 'block' | 'day' | 'note' | 'test';
  block: Block | null;
  note: string | null;
  /** When that reminder is for: the phone usually rings before it. */
  at?: string | null;
}

/** The time a reminder is for that is closest to now: it rings around it, also over midnight. */
export function reminderTime(r: Pick<Reminder, 'at_time' | 'on_date'>, now: Date, tz: string): string {
  const today = localDate(now, tz);
  const days = r.on_date ? [r.on_date] : [-1, 0, 1].map((n) => addDays(today, n));
  const away = (at: Date) => Math.abs(at.getTime() - now.getTime());
  return days.map((d) => localToUtc(`${d}T${hhmm(r.at_time)}`, tz)).sort((a, b) => away(a) - away(b))[0].toISOString();
}

export interface CallContext {
  romanUrdu: boolean;
  name: string;
  now: string; // "Wednesday 2026-11-04, 19:52"
  today: string;
  about: CallSubject['about'];
  note: string | null;
  /** The time their reminder is for, "at 17:30, in 15 minutes". */
  noteAt: string | null;
  /** Something on the calendar: what it is and how soon. */
  subject: {
    item: number;
    title: string;
    kind: Block['kind'];
    minutesUntil: number; // negative once it has started
    why: string | null;
  } | null;
  /** Today's rest and tomorrow, numbered from 1 in this order. */
  plan: string[];
  later: string[]; // the days after that, one line each
  goals: string[];
  reminders: string[]; // calls and reminders of their own already set
  freeTimes: string[]; // "today 21:30", "tomorrow 07:00"
  offered: string[]; // the times the agent just offered, "tomorrow 20:00"
  /** Titles are private: the phone may be on speaker. */
  hideTitles: boolean;
  /** The app reads the plan out itself when asked (2.0 and later). */
  readsPlan: boolean;
}

const minutesText = (n: number) => `${n} minute${n === 1 ? '' : 's'}`;
const howSoon = (minutes: number) => (minutes > 0 ? `in ${minutesText(minutes)}` : minutes === 0 ? 'now' : `${minutesText(-minutes)} ago`);

const dayWord = (date: string, today: string) => {
  const d = daysBetween(today, date);
  return d === 0 ? 'today' : d === 1 ? 'tomorrow' : `${WEEKDAYS_LONG[weekdayOf(date)]} ${date}`;
};

const OPEN = new Set<Block['status']>(['planned', 'snoozed', 'in_progress']);
const MOST_ITEMS = 14;

/**
 * What they can talk about by number: what is left of today, what they missed today, and
 * tomorrow. What the call is about is always among them.
 */
export function callItems(state: AppState, now: Date, block: Block | null = null): Block[] {
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const tomorrow = addDays(today, 1);
  const items = state.blocks
    .filter((b) => b.id !== block?.id)
    .filter((b) => {
      const day = localDate(b.starts_at, tz);
      return OPEN.has(b.status) ? new Date(b.ends_at) > now && (day === today || day === tomorrow) : b.status === 'missed' && day === today;
    })
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
    .slice(0, MOST_ITEMS - (block ? 1 : 0));
  return (block ? [...items, block] : items).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

/** Everything the agent needs to know, in the person's local time. */
export function callContext(
  state: AppState,
  subject: CallSubject,
  now: Date,
  freeStarts: string[],
  offered: string[] = [],
  readsPlan = true,
): CallContext {
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const { block } = subject;
  const goal = state.goals.find((g) => g.id === block?.goal_id);
  const items = callItems(state, now, block);
  const span = (b: Block) => `${dayWord(localDate(b.starts_at, tz), today)} ${localTime(b.starts_at, tz)}–${localTime(b.ends_at, tz)}`;
  const kind = (b: Block) => [
    b.kind === 'session' ? 'focus session' : '',
    b.status === 'missed' ? 'missed' : b.status === 'in_progress' ? 'running now' : b.status === 'done' || b.status === 'skipped' ? b.status : '',
  ].filter(Boolean).join(', ');

  const later: string[] = [];
  for (let i = 2; i <= 6; i++) {
    const day = addDays(today, i);
    const on = state.blocks
      .filter((b) => OPEN.has(b.status) && localDate(b.starts_at, tz) === day)
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .slice(0, 6)
      .map((b) => `${localTime(b.starts_at, tz)} ${b.title}`);
    if (on.length) later.push(`${WEEKDAYS_SHORT[weekdayOf(day)]} ${day}: ${on.join(', ')}`);
  }

  return {
    romanUrdu: state.profile.language === 'ur-Latn',
    name: state.profile.display_name?.trim() ?? '',
    now: `${WEEKDAYS_LONG[weekdayOf(today)]} ${today}, ${localTime(now, tz)}`,
    today,
    about: subject.about,
    note: subject.note,
    noteAt: subject.at ? `at ${localTime(subject.at, tz)}, ${howSoon(Math.round(minutesBetween(now, subject.at)))}` : null,
    subject: block
      ? {
        item: items.indexOf(block) + 1,
        title: state.profile.hide_titles ? (block.kind === 'session' ? 'your focus session' : 'your next commitment') : block.title,
        kind: block.kind,
        minutesUntil: Math.round(minutesBetween(now, block.starts_at)),
        why: goal?.why ?? null,
      }
      : null,
    plan: items.map((b) => `${span(b)} ${b.title}${kind(b) ? ` (${kind(b)})` : ''}`),
    later,
    goals: state.goals.filter((g) => g.status === 'active').map((g) => g.title).slice(0, 8),
    reminders: state.reminders.filter((r) => r.enabled).slice(0, 6).map((r) =>
      `${r.on_date ? dayWord(r.on_date, today) : r.weekdays.length === 7 ? 'every day' : `every ${r.weekdays.map((d) => WEEKDAYS_SHORT[d]).join(', ')}`} ` +
      `${hhmm(r.at_time)} ${r.about === 'schedule' ? 'their plan' : `"${r.title}"`}`
    ),
    freeTimes: freeStarts.map((s) => `${dayWord(localDate(s, tz), today)} ${localTime(s, tz)}`),
    offered: offered.map((o) => `${dayWord(o.slice(0, 10), today)} ${o.slice(11)}`),
    hideTitles: state.profile.hide_titles,
    readsPlan,
  };
}

/**
 * Which free starts to offer: the soonest few, at least an hour apart, plus the one
 * closest to the item's own time tomorrow ("kal isi waqt").
 */
export function pickFreeTimes(starts: string[], block: Pick<Block, 'starts_at'> | null, soon = 3): string[] {
  const at = (s: string) => new Date(s).getTime();
  const sorted = starts.filter((s) => !Number.isNaN(at(s))).sort((x, y) => at(x) - at(y));
  const picked: string[] = [];
  for (const s of sorted) {
    if (picked.length === soon) break;
    if (!picked.length || at(s) - at(picked[picked.length - 1]) >= 3_600_000) picked.push(s);
  }
  if (!block) return picked;
  const tomorrow = at(block.starts_at) + 24 * 3_600_000;
  let closest: string | null = null;
  for (const s of sorted) if (closest === null || Math.abs(at(s) - tomorrow) < Math.abs(at(closest) - tomorrow)) closest = s;
  if (closest && !picked.includes(closest) && Math.abs(at(closest) - tomorrow) <= 3 * 3_600_000) picked.push(closest);
  return picked;
}


/** Why the phone rang, for the agent. */
function whyCalled(c: CallContext): string {
  if (c.subject) {
    const s = c.subject;
    const until = `${s.minutesUntil < 0 ? 'started' : 'starts'} ${howSoon(s.minutesUntil)}`;
    return `You called because ${s.kind === 'session' ? 'the focus session ' : ''}"${s.title}" (item ${s.item}) ${until}.` +
      (s.why ? ` Why it matters to them (use it only briefly, to encourage): ${s.why}` : '');
  }
  if (c.about === 'note') return `You called because they asked you to remind them: "${c.note}"${c.noteAt ? `, ${c.noteAt}` : ''}.`;
  if (c.about === 'test') return 'They started this call themselves, to try out how your calls work.';
  return 'You called to tell them their plan, and have just read it out.';
}

/**
 * How to talk and what to do first, then this call, their plan and the time: a beginning the
 * provider has seen before doesn't count against the minute's limit, so the second and every
 * later turn of a call costs only what is new in it.
 */
export function callSystemPrompt(c: CallContext): string {
  // examples in their language, so an English call doesn't drift into Roman Urdu
  const ex = (urdu: string, english: string) => (c.romanUrdu ? urdu : english);
  const lang = c.romanUrdu
    ? 'Speak Roman Urdu (Urdu in English letters) the everyday way people in Pakistan talk on the phone, with the usual English words mixed in (session, time, start, break). Use polite "aap".'
    : 'Speak simple, friendly English.';
  const voice = c.romanUrdu
    ? '"reply_voice" is the same words in Urdu script for the Urdu voice, with times and numbers written as spoken ("ساڑھے آٹھ بجے", "دس منٹ"); English words may stay in English letters.'
    : '"reply_voice" is the same as "reply" (in Urdu script when you speak Urdu).';
  const one = c.subject !== null; // the call is about one thing on their plan
  const lines = (label: string, list: string[]) => (list.length ? `\n${label}: ${list.join('; ')}.` : '');
  return `You are DeepWork's caller. DeepWork is the app of the person you talk to, for focus sessions and their daily plan. You are on a live phone call with them.

How you talk:
- ${lang} If they answer in another language (English or Urdu), switch to theirs.
- Sound like a warm, caring friend, not a robot or a form. Short natural sentences, no lists, no markdown, no emojis.
- One or two sentences per reply, at most 25 words. Ask one thing at a time.
- ${c.romanUrdu ? 'Say times the way people say them: "shaam 7 baje", "raat 8 baje", "subah 9:30 baje", never "20:00".' : 'Say times the way people say them: "7 pm", "8:30 tonight", never "20:00".'}${c.hideTitles ? '\n- They keep the names of their items private: never say one aloud, say "your focus session" or "your commitment" and its time.' : ''}
- "reply" is what you say. ${voice}
- "heard" is what they just said, written ${c.romanUrdu ? 'in Roman Urdu' : 'in English'} (fix obvious transcription slips); empty when they said nothing.
- "asked_date" and "asked_time": if in their latest words they ask for something on their plan to be at a specific time (${ex('"kal aath baje kar do", "6 baje ho sakta hai?"', '"move it to 8 tomorrow", "can we do 6?"')}), that day (YYYY-MM-DD) and time (HH:MM, 24-hour), even if you think it is taken; otherwise null (also for a call, a reminder or something new). The app checks that time itself.

Put exactly one action in "action". Whenever you talk about something on their plan, also with "none", put its number in "item"${one ? ' (null: what this call is about)' : ''}.
- start: they start that focus session now.
- snooze: it starts a little later; "minutes" from 5 to 120. The item itself moves, so say so: ${ex('"Theek hai, session 10 minute baad kar diya"', '"Okay, the session is now 10 minutes later"')} (not "reminder set").
- move: another time for it; "date" (YYYY-MM-DD) and "time" (HH:MM, 24-hour). Never move it to a time they haven't said or agreed to.
- skip: not this time; if they said why, a few English words in "request" ("Not feeling well").
- done: they already did it.
- add: something new on their calendar once (gym, a class, an errand, study): "title" (short, e.g. "Gym"; for a session of one of their goals the goal's exact name), "date", "time", "minutes" (how long; 60 if they didn't say), "focus" true for study or deep work (it gets a timer). It is checked and saved at once.
- remind: they want a call or a reminder at a time (${ex('"5 baje call karna", "20 minute baad phir yaad dilana"', '"call me at 5", "remind me again in 20 minutes"')}): "title" is what for, in a few words (${ex('"mujhe 6 baje call karna, paudon ko pani dena hai": "Paudon ko pani dena"', '"call me at 6, I have to water the plants": "Water the plants"')}; null only when they gave nothing: ${c.about === 'note' ? `you will call about "${c.note}" again` : 'you will tell them their plan then'}), and "date" and "time", or "minutes" from now. It takes no time on the calendar. You will call them then, so say so.
- ${c.readsPlan ? `plan: they ask what is on their plan or schedule: "date" is the day they mean. The app reads that day out right after your words, so only say something like ${ex('"Ji, suniye."', '"Sure, here it is."')} and never list it yourself.` : 'For a question about their plan: none, and tell them in short, each thing with its time.'}
- change: any other change, or several at once (their weekly rhythm, removing something from every week, a call or reminder every day, how early calls come): write the whole request in plain English in "request", with the names, days and times, e.g. "Move Friday's gym to Saturday 6 pm". It is checked and saved at once.
- none: just talking, or you need to ask something.${c.about === 'note' ? `
For "${c.note}" itself leave "item" null: done when they did it or will do it now, skip for not this time (after either it stays quiet); snooze or move when they want your call again a little later or at another time: say that you will call them then (${ex('"Theek hai, das minute baad phir call aayegi."', '"Okay, I will call you again in ten minutes."')}).` : ''}

Rules:
- The action you return is carried out at once. So never ask ${ex('"theek hai?"', '"okay?"')} or "confirm?" about it: say it is done, e.g. ${ex('"Theek hai, session 9:06 par kar diya."', '"Okay, the session is now at 9:06."')}
- Only the app knows what is free. Suggest only times from "Free times" (one or two), and never say a time is taken or clashes unless a note tells you so. When they name a time for something, return move with exactly that time: it is checked, and if it is taken you will be told what is free near it.
- When you suggest or offer something (${ex('"8 baje kar doon?"', '"Shall I move it to 8?"')}), that is a question: action none, and wait for their yes.
- A time with no day means the day you were talking about. ${ex('"Aath baje"', '"At 8"')} while talking about the evening means 20:00; if morning or evening is unclear, ask (${ex('"subah ya shaam?"', '"morning or evening?"')}). For remind it is the next time the clock shows it.
- If what they said is unclear, cut off, or doesn't answer you (a stray word like "you" or "hmm", noise), don't act: action none, and ask again in a few words.
- Never do an action again that you already did in this call, unless they clearly ask for it again.
- Act only on a clear decision. ${ex('"Haan", "theek hai", "kar do"', '"Yes", "okay", "do it"')} right after you suggested something is a clear yes to that suggestion, and so is repeating it loosely: after you offered tomorrow 20:00, ${ex('"theek hai, aath baje kar do"', '"okay, make it 8"')} means move it to tomorrow 20:00.
- Something new they ask for: if they clearly said what, the day and the time, do it now and say it back (${ex('"Theek hai, kal shaam 7 baje gym, ek ghante ke liye, add kar diya"', '"Okay, gym tomorrow at 7 pm for an hour is added"')}). If anything is missing or unclear, or it is a bigger change (like their weekly rhythm), first ask once (action none), e.g. ${ex('"Kal shaam 7 baje gym, ek ghante ke liye, add kar doon?"', '"Shall I add gym tomorrow at 7 pm for an hour?"')}, and on their yes do it. If it can't be done you will be told why.
- If they are vague (${ex('"dekhta hoon", "pata nahi"', '"let me see", "not sure"')}), suggest one concrete option${one ? ' (start now, or one free time)' : ''} and ask.
- ${c.about === 'day' || c.about === 'test'
    ? `After an action, say in a few words that it is done and ask if there is anything else (${ex('"Aur kuch?"', '"Anything else?"')}); when they say no, thank them and end the call warmly (end_call true).`
    : 'After an action, say in a few words that it is done and end the call warmly (end_call true), unless they want something else.'}
- end_call true when they say bye, are busy, or want to hang up: say a short goodbye.

This call: ${c.name ? `you are talking to ${c.name}. ` : ''}${whyCalled(c)}
Calendar (use it for every date): ${calendarLine(c.today, 9)}.
Their plan for today and tomorrow${c.plan.length ? ` (the number is its "item"):\n${c.plan.map((l, i) => `${i + 1}. ${l}`).join('\n')}` : ': nothing.'}${lines('After that', c.later)}${lines('Their goals', c.goals)}${lines('Calls and reminders they already set', c.reminders)}
Free times${one ? ' for this' : ''}: ${c.freeTimes.length ? c.freeTimes.join(', ') : 'none found soon'}.${c.offered.length ? `\nYou just offered: ${c.offered.join(', ')}. If they pick one (${ex('"aath baje", "pehla wala"', '"8", "the first one"')}), use exactly that day and time.` : ''}
Now: ${c.now}.`;
}

/** The call so far plus their latest words, as one message (the model sees the whole call). */
export function callUserMessage(history: CallLine[], said: string | null): string {
  if (!said && history.length === 0) {
    return 'The call was just answered. They have not said anything yet: greet them by name, say what it is about and how soon in a natural way, and ask if they are starting (action none).';
  }
  const lines = history.map((l) => `${l.who === 'agent' ? 'You' : 'They'}: ${l.text}`).join('\n');
  return `${lines ? `The call so far:\n${lines}\n\n` : ''}They now say: "${said ?? ''}"`;
}

/** The times offered on the last turn, from the call's pending state the app sends back. */
export function offeredFrom(pending: unknown): string[] {
  const list = (pending as { offered?: unknown } | null)?.offered;
  if (!Array.isArray(list)) return [];
  return list.filter((o): o is string => typeof o === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(o)).slice(0, 4);
}

// A day or part of the day: then they said which time they mean, so their words stand.
const WHEN = /\b(aaj|kal|parson|subah|dopahar|dopehar|shaam|sham|raat|today|tomorrow|tonight|morning|afternoon|evening|night|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday|peer|mangal|budh|jumerat|jumma|hafta|itwaar|itwar)\b/i;

/**
 * "Aath baje kar do" right after offering 6 or 8 pm tomorrow means the 8 pm that was
 * offered, whatever day or half of the day the model put on it.
 */
export function matchOffered(a: CallAction, offered: string[], said: string | null): CallAction {
  if ((a.type !== 'move' && a.type !== 'add') || !a.time || !offered.length || (said && WHEN.test(said))) return a;
  if (offered.includes(`${a.date}T${a.time}`)) return a;
  const [h, m] = a.time.split(':').map(Number);
  const hits = offered.filter((o) => {
    const [oh, om] = o.slice(11).split(':').map(Number);
    return oh % 12 === h % 12 && om === m;
  });
  return hits.length === 1 ? { ...a, date: hits[0].slice(0, 10), time: hits[0].slice(11) } : a;
}

/** What was already done on this call (action keys), from the pending state the app sends back. */
export function doneFrom(pending: unknown): string[] {
  const list = (pending as { done?: unknown } | null)?.done;
  return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string' && d.length <= 120).slice(-20) : [];
}

/** What the call is about, and what can be named by number. */
export interface CallScope {
  subject: CallSubject;
  items: Block[];
}

const ON_ITEM = new Set<CallActionType>(['start', 'snooze', 'move', 'skip', 'done']);

/** It is about what they asked to be reminded of, which is not on the calendar. */
const onNote = (a: Pick<CallAction, 'item'>, subject: CallSubject) => subject.about === 'note' && !a.item;

/** "Later" and "at 7" on a call about their own reminder: another call about it, nothing moves on the calendar. */
export function callAgain(a: CallAction, subject: CallSubject): CallAction {
  if (!onNote(a, subject)) return a;
  if (a.type === 'snooze') return { ...a, type: 'remind', title: null, date: null, time: null, minutes: a.minutes ?? 10 };
  return a.type === 'move' ? { ...a, type: 'remind', title: null } : a;
}

/** The item an action is for: the one with its number, or what the call is about. */
export function targetOf(a: Pick<CallAction, 'item'>, { subject, items }: CallScope): Block | null {
  return a.item ? items[a.item - 1] ?? null : subject.block;
}

/** The same key twice means the same change twice. */
export function actionKey(a: CallAction, scope: CallScope): string | null {
  const on = targetOf(a, scope)?.id;
  switch (a.type) {
    case 'start':
    case 'skip':
    case 'done':
    case 'snooze':
      return on ? `${a.type}@${on}` : null;
    case 'move':
      return on && a.date && a.time ? `move@${on}@${a.date}T${a.time}` : null;
    case 'add':
      return a.title && a.date && a.time ? `add@${a.title.toLowerCase()}@${a.date}T${a.time}` : null;
    case 'remind':
      return a.time ? `remind@${(a.title ?? '').toLowerCase().slice(0, 80)}@${a.date ?? ''}T${a.time}` : `remind@+${a.minutes ?? ''}`;
    case 'change':
      return a.request ? `change@${a.request.toLowerCase().slice(0, 100)}` : null;
    default:
      return null;
  }
}

// A number or "again": they did ask for more ("aur das minute", "10 more minutes", "phir se").
const AGAIN = /\d|\b(das|paanch|panch|pandrah|bees|tees|aadha|aadhe|five|ten|fifteen|twenty|thirty|again|more|phir|dobara)\b/i;

/** "Theek hai" after a snooze is not another snooze: nothing is done twice in one call. */
export function holdRepeat(a: CallAction, done: string[], said: string | null, scope: CallScope): CallAction {
  const key = actionKey(a, scope);
  if (!key || !done.includes(key)) return a;
  if (a.type === 'snooze' && said && AGAIN.test(said)) return a;
  return { ...a, type: 'none' };
}

// "5 baje phir call karna" is about the call, not about moving what the call is about.
const CALL_ME = / (?:calls?|phone|remind[a-z]*|yaa?d|bula[a-z]*|alarm|کال|فون|یاد|الارم) /;
const askForCall = (said: string) => CALL_ME.test(` ${plain(said)} `);

/**
 * They asked for something on their plan at a time and the agent didn't move it (often
 * because it thought the time was taken, and it is bad at working that out): the app checks
 * that time itself. Returns the move to try, or null.
 */
export function askedMove(r: CallReply, offered: string[], said: string | null, scope: CallScope): CallAction | null {
  if (r.action.type !== 'none' || !r.asked_date || !r.asked_time || !targetOf(r.action, scope)) return null;
  if (said && askForCall(said)) return null;
  return matchOffered({ ...r.action, type: 'move', date: r.asked_date, time: r.asked_time }, offered, said);
}

// "... kar doon?", "Shall I move it?": an offer, not a decision.
const OFFER = /((?:kar|rakh|laga|bula|bata|hata|daal|de) (?:doon|dun|du|dein|den|dain|lein|len|lun|loon)|kar(?:oon|un)|kar diya jaye|chah(?:e|ai)n ?ge|theek rahega|sahi rahega|shall i|should i|want me to|do you want|would you like)\b[^?.!]*\?/i;

/** A reply that offers to do something waits for their yes: nothing is done this turn. */
export function holdOffer(r: CallReply): CallReply {
  if (r.action.type === 'none' || !OFFER.test(r.reply)) return r;
  return { ...r, action: { ...r.action, type: 'none' }, end_call: false };
}

/** Someone is on the phone: never wait out a rate limit when another model can answer. */
const onTheLine = (opts: ChatOptions = {}): ChatOptions => ({ standIns: config.llm.standIns, ...opts });

export async function callReply(c: CallContext, history: CallLine[], said: string | null, note?: string, opts: ChatOptions = {}): Promise<CallReply> {
  const messages: ChatMessage[] = [
    { role: 'system', content: callSystemPrompt(c) },
    { role: 'user', content: callUserMessage(history, said) },
  ];
  if (note) messages.push({ role: 'user', content: note });
  const answer = async (waitBudgetMs: number): Promise<CallReply> => {
    const out = await chatJson(
      messages,
      CALL_JSON_SCHEMA as unknown as Record<string, unknown>,
      'deepwork_call',
      // The provider counts the answer cap against its per-minute limit, so keep it close to what a turn needs.
      onTheLine({ reasoningEffort: 'low', maxTokens: 700, waitBudgetMs, ...opts }),
    );
    const parsed = CallReplySchema.safeParse(out.data);
    if (!parsed.success || !parsed.data.reply) throw new HttpError(502, 'ai_failed', 'The call agent could not answer.');
    const { action, asked_date, ...rest } = parsed.data;
    return {
      ...rest,
      asked_date: asked_date && comingYear(asked_date, c.today),
      action: { ...action, date: action.date && comingYear(action.date, c.today) },
    };
  };
  const first = await answer(15_000);
  const off = note ? '' : [
    wrongDate(first, said, c.today) ?? notTheNext(first, said, c),
    c.about === 'note' ? null : forNothing(first, said),
  ].filter(Boolean).join(' ');
  if (!off) return holdOffer(first);
  messages.push({ role: 'assistant', content: JSON.stringify(first) }, { role: 'user', content: `${off} Return the whole JSON object again.` });
  // they are waiting on the phone: without a second answer the first one stands
  return holdOffer(await answer(3000).catch(() => first));
}

/** The day in the answer is not the one they named: what to tell the agent about it, or null. */
export function wrongDate({ action: a, asked_date }: CallReply, said: string | null, today: string): string | null {
  const dates = [...new Set([a.date, asked_date].filter((d): d is string => !!d))];
  return said ? otherDay(said, dates.map((date) => ({ date, night: !!a.time && a.time < '05:00' })), today) : null;
}

/**
 * "Call me at ten", without a day, is the next time the clock shows it, whatever day the talk was
 * about: what to tell the agent when it took another one, or null.
 */
export function notTheNext({ action: a }: CallReply, said: string | null, c: Pick<CallContext, 'now' | 'today'>): string | null {
  if (a.type !== 'remind' || !a.date || !a.time || !said || !askForCall(said) || !noDaySaid(said)) return null;
  const next = a.time > c.now.slice(-5) ? c.today : addDays(c.today, 1);
  if (a.date === next) return null;
  return `They named no day, so it is the next time the clock shows ${a.time}: ${dated(next)}, not ${dated(a.date)}. If they named that day for this call before, keep it.`;
}

// "ammi ko phone karna hai", "I have to take my medicine": they said what the call is for
const WHAT_FOR = [
  / [a-z]{2,}n(?:a|i|e|ay|ey) (?:hai|hain|he|hy|h|hoga|hogi) /,
  / (?:i (?:have|need|want) to|i must|ive got to|i gotta|because|about) /,
  / [^ ]+(?:نا|نی|نے) (?:ہے|ہیں|ہوگا|ہوگی) /,
];
const THEIR_PLAN = / (?:schedule|plans?|kya|kia|what|شیڈول|پلان|کیا) /;

/** A call that would only read out their plan, though they said what it is for: what to tell the agent, or null. */
export function forNothing({ action: a }: CallReply, said: string | null): string | null {
  const words = ` ${plain(said ?? '')} `;
  if (a.type !== 'remind' || a.title || THEIR_PLAN.test(words) || !WHAT_FOR.some((form) => form.test(words))) return null;
  return 'If they said what you should call them for, put it in "title" in a few words and say it back; if they only said why not now, answer the same again.';
}

// ───────────────────────── carrying out what they decided

export interface Outcome {
  ok: boolean;
  /** Something in their schedule changed (the app refreshes). */
  changed: boolean;
  /** Why it could not be done, for the agent to explain. */
  problem?: string;
  /** Free times offered instead (local "YYYY-MM-DDTHH:MM"), kept by the app for the next turn. */
  offered?: string[];
  /** Said instead of the agent's line (the assistant's answer to a question about their week). */
  say?: { text: string; voice: string };
  /** The item it was about (a session just started opens when the call ends). */
  block_id?: string;
  /** The day to read out. */
  date?: string;
  /** What a bigger change turned out to be: reading the plan, or starting something. */
  as?: 'plan' | 'start';
  /** Their reminder is settled: the phone says no more about it this time. */
  finished?: boolean;
  /** Another thing is at the time they asked for. */
  taken?: string;
  /** Not the main model but a stand-in worked it out: what is saved now, to be said back to them. `line`: in one sentence, when that is easy. */
  saved?: { list: string; line: Question | null };
  /** No model has room, and nothing is wrong with what they asked: seconds until one has. */
  busy?: number;
}

interface ClashDetail {
  title?: string;
  starts_at?: string;
  ends_at?: string;
}

const takenBy = (err: unknown): string | undefined =>
  err instanceof HttpError && err.code === 'clash' ? (err.extra?.with as ClashDetail | undefined)?.title : undefined;

function problemOf(err: unknown, tz: string, today: string): string {
  if (err instanceof HttpError) {
    const w = (err.extra?.with ?? null) as ClashDetail | null;
    if (err.code === 'clash' && w?.title) {
      const when = w.starts_at && w.ends_at
        ? ` (${dayWord(localDate(w.starts_at, tz), today)} ${localTime(w.starts_at, tz)}–${localTime(w.ends_at, tz)})`
        : '';
      return `that time is taken by ${w.title}${when}`;
    }
    return err.message;
  }
  return (err as Error).message ?? 'it could not be done';
}

export interface ActionInput extends CallScope {
  db: Pick<Db, 'rpc' | 'insert'>;
  state: AppState;
  now: Date;
}

const LIVE = new Set<Block['status']>(['planned', 'snoozed', 'missed']);

/** "AI Agent project" is a session of that goal, not something new. */
function goalNamed(state: AppState, title: string, focus: boolean): AppState['goals'][number] | undefined {
  const bare = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const name = bare(title);
  const active = state.goals.filter((g) => g.status === 'active');
  const near = focus && name.length >= 4 ? active.filter((g) => bare(g.title).includes(name) || name.includes(bare(g.title))) : [];
  return active.find((g) => bare(g.title) === name) ?? (near.length === 1 ? near[0] : undefined);
}

/** When to call again: "at 5" is the next time the clock shows it, "in 20 minutes" is from now. */
function remindAt(a: CallAction, now: Date, tz: string): Date | null {
  if (a.time) {
    const today = localDate(now, tz);
    const at = localToUtc(`${a.date ?? today}T${a.time}`, tz);
    return !a.date && at <= now ? localToUtc(`${addDays(today, 1)}T${a.time}`, tz) : at;
  }
  // to the full minute, never sooner than asked
  return a.minutes && a.minutes > 0 ? new Date(Math.ceil((now.getTime() + a.minutes * 60_000) / 60_000) * 60_000) : null;
}

export async function runCallAction(a: CallAction, input: ActionInput): Promise<Outcome> {
  const { db, state, now, subject } = input;
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const cannot = (problem: string): Outcome => ({ ok: false, changed: false, problem });
  if ((a.type === 'done' || a.type === 'skip') && onNote(a, subject)) return { ok: true, changed: false, finished: true };
  const target = ON_ITEM.has(a.type) ? targetOf(a, input) : null;
  if (ON_ITEM.has(a.type) && !target) return cannot('it is not clear which item on their plan they mean, so ask which one');
  const done = (changed = true): Outcome => ({ ok: true, changed, ...(target ? { block_id: target.id } : {}) });
  const blockAction = (action: string, p: Record<string, unknown> = {}) =>
    db.rpc('block_action', { p_id: target!.id, p_action: action, p });
  try {
    switch (a.type) {
      case 'start':
        // only a focus session has a timer to start; running or finished ones stay as they are
        if (target!.kind !== 'session' || !LIVE.has(target!.status)) return done(false);
        await blockAction('start');
        return done();
      case 'snooze':
        await blockAction('snooze', { minutes: Math.min(120, Math.max(5, a.minutes ?? 10)) });
        return done();
      case 'move': {
        if (!a.date || !a.time) return cannot('the day or time was missing');
        const at = localToUtc(`${a.date}T${a.time}`, tz);
        try {
          await blockAction('move', { starts_at: at.toISOString() });
        } catch (err) {
          // say what is free just before and after the time they asked for
          const near = await freeNear(input, at, Math.round(minutesBetween(target!.starts_at, target!.ends_at)), target!.id);
          return { ...failedWithNear(problemOf(err, tz, today), near), taken: takenBy(err) };
        }
        return done();
      }
      case 'skip': {
        const reason = a.request?.trim().slice(0, 120);
        await blockAction('skip', reason ? { reason } : {});
        return done();
      }
      case 'done':
        await blockAction('finish');
        return done();
      case 'add': {
        const title = a.title?.trim();
        if (!title || !a.date || !a.time) return cannot('what to add, its day or its time was missing');
        const at = localToUtc(`${a.date}T${a.time}`, tz);
        if (at.getTime() <= now.getTime()) return cannot('that time has already passed');
        const goal = goalNamed(state, title, a.focus === true);
        const minutes = Math.min(goal ? 480 : 1440, Math.max(5, a.minutes ?? goal?.rule?.duration_min ?? 60));
        try {
          if (goal) await db.rpc('add_session', { p: { goal_id: goal.id, starts_at: at.toISOString(), minutes } });
          else {
            await db.rpc('save_commitment', {
              p: { title, focus: a.focus === true, weekdays: [], start_time: a.time, duration_min: minutes, one_off_date: a.date, starts_on: null },
            });
          }
        } catch (err) {
          return { ...failedWithNear(problemOf(err, tz, today), await freeNear(input, at, minutes, null)), taken: takenBy(err) };
        }
        return done();
      }
      case 'remind': {
        const at = remindAt(a, now, tz);
        if (!at) return cannot('the time for the call was missing');
        if (at <= now) return cannot('that time has already passed');
        // "again in 20 minutes" on a call about their own reminder is that reminder again
        const title = a.title?.trim() || (subject.about === 'note' ? subject.note?.trim() : '');
        const local = localStamp(at, tz);
        await db.rpc('save_reminder', {
          p: {
            title: (title || 'My schedule').slice(0, 80), about: title ? 'note' : 'schedule', mode: 'call',
            on_date: local.slice(0, 10), at_time: local.slice(11), weekdays: [],
            // they said when to call: exactly then
            lead_min: 0, call_lead_min: 0,
          },
        });
        return done();
      }
      case 'plan':
        return { ok: true, changed: false, date: a.date ?? today };
      case 'change':
        return await planChange(a.request ?? '', input);
      default:
        return done(false);
    }
  } catch (err) {
    const busy = err instanceof HttpError && (err.code === 'ai_busy' || err.code === 'ai_failed');
    return { ...cannot(problemOf(err, tz, today)), ...(busy ? { busy: Number(err.extra?.retry_in) || 60 } : {}) };
  }
}

interface Near {
  local: string; // "2026-11-05T20:00"
  label: string; // "tomorrow 20:00"
}

const failedWithNear = (problem: string, near: Near[]): Outcome => ({
  ok: false,
  changed: false,
  problem: near.length ? `${problem}; free near then: ${near.map((n) => n.label).join(', ')}` : problem,
  offered: near.map((n) => n.local),
});

/** The free start closest before and closest after a time, for something this long. */
async function freeNear({ db, state, now }: Pick<ActionInput, 'db' | 'state' | 'now'>, at: Date, minutes: number, ignore: string | null): Promise<Near[]> {
  const tz = state.profile.timezone;
  const hour = 3_600_000;
  try {
    const slots = await db.rpc<{ starts_at: string }[]>('free_slots', {
      p_duration_min: minutes,
      p_from: new Date(Math.max(now.getTime(), at.getTime() - 4 * hour)).toISOString(),
      p_to: new Date(at.getTime() + 5 * hour).toISOString(),
      p_limit: 60,
      p_ignore: ignore,
      p_step_min: 15,
    });
    if (!Array.isArray(slots)) return [];
    const times = slots.map((s) => new Date(s.starts_at)).filter((d) => !Number.isNaN(d.getTime()));
    const before = times.filter((d) => d < at).sort((x, y) => y.getTime() - x.getTime())[0];
    const after = times.filter((d) => d > at).sort((x, y) => x.getTime() - y.getTime())[0];
    const today = localDate(now, tz);
    return [before, after].filter((d): d is Date => !!d).map((d) => ({
      local: `${localDate(d, tz)}T${localTime(d, tz)}`,
      label: `${dayWord(localDate(d, tz), today)} ${localTime(d, tz)}`,
    }));
  } catch {
    return [];
  }
}

/**
 * Any other change, which they already said yes to: the assistant plans and checks it and
 * it is saved; a clash or an open question goes back to the agent to explain.
 */
async function planChange(request: string, input: Pick<ActionInput, 'db' | 'state' | 'now'>): Promise<Outcome> {
  const { db, state, now } = input;
  const tz = state.profile.timezone;
  const romanUrdu = state.profile.language === 'ur-Latn';
  if (!request.trim()) return { ok: false, changed: false, problem: 'what to change was unclear' };
  const { plan, model } = await planWithLlm(
    request,
    promptContext(state, now),
    [],
    // The agent already wrote the request as one plain sentence, so quick thinking is enough; a
    // small cap leaves room in the same minute. The main model is worth a short wait. After that
    // another one plans it: it misreads some, so what it saved is said back to them.
    { reasoningEffort: 'low', maxTokens: 1200, moreTokens: 2500, patienceMs: 8000, waitBudgetMs: 12_000 },
  );
  const actions = await resolvePlan(plan, { state, now }, db);
  const run = await db.insert<{ id: string }>('assistant_runs', {
    transcript: `(call) ${request}`.slice(0, 2000),
    language: romanUrdu ? 'ur' : 'en',
    plan: { ...plan, meta: { source: 'call' } },
    checks: actions,
  });
  const changes = actions.filter((x) => MUTATING_TYPES.includes(x.type));
  const open = actions.find((x) => x.status === 'needs_answer' || x.status === 'clash' || x.status === 'invalid');
  if (open) {
    const why = open.status === 'needs_answer'
      ? `it needs one more detail: ${open.question ?? open.summary}`
      : `${open.summary}: ${open.note ?? 'that time is taken'}`;
    return { ok: false, changed: false, problem: why };
  }
  if (changes.length === 0) {
    const show = actions.find((x) => x.type === 'show_schedule' || x.type === 'call_now');
    if (show) return { ok: true, changed: false, as: 'plan', date: show.local_date ?? localDate(now, tz) };
    const start = actions.find((x) => x.type === 'start_now');
    if (start) return await startNow(start, input);
    // nothing to change (a question about their week): the assistant's answer is the reply
    return { ok: true, changed: false, say: { text: plan.reply_text, voice: plan.reply_tts || plan.reply_text } };
  }
  await db.rpc('assistant_apply', { p_run: run.id, p_indexes: changes.map((x) => x.index) });
  if (!fromStandIn(model)) return { ok: true, changed: true };
  const list = changes.map((x) => [x.done_label ?? x.summary, x.when].filter(Boolean).join(' ')).join('; ');
  return { ok: true, changed: true, saved: { list, line: state.profile.hide_titles ? null : savedLine(changes, tz, localDate(now, tz)) } };
}

/** "Let's start now": the planned session begins, or a new one for this long. */
async function startNow(a: ResolvedAction, { db, state, now }: Pick<ActionInput, 'db' | 'state' | 'now'>): Promise<Outcome> {
  try {
    if (a.session_id) {
      const running = state.blocks.some((b) => b.id === a.session_id && b.status === 'in_progress');
      if (!running) await db.rpc('block_action', { p_id: a.session_id, p_action: 'start', p: {} });
      return { ok: true, changed: !running, as: 'start', block_id: a.session_id };
    }
    const goal = state.goals.find((g) => g.id === a.goal_id);
    const block = await db.rpc<{ id: string }>('start_focus', {
      p: { minutes: a.duration_min ?? goal?.rule?.duration_min ?? 60, goal_id: goal?.id ?? null, title: goal ? null : a.title ?? null },
    });
    return { ok: true, changed: true, as: 'start', block_id: block.id };
  } catch (err) {
    return { ok: false, changed: false, problem: problemOf(err, state.profile.timezone, localDate(now, state.profile.timezone)) };
  }
}

/** When the model can't be reached mid-call: say so kindly and hang up. */
export function fallbackLine(romanUrdu: boolean): { text: string; voice: string } {
  return romanUrdu
    ? { text: 'Maaf kijiye, abhi line theek nahi. Session app mein dekh lijiye. Allah Hafiz.', voice: 'معاف کیجیے، ابھی لائن ٹھیک نہیں۔ سیشن ایپ میں دیکھ لیجیے۔ اللہ حافظ۔' }
    : { text: "Sorry, the line isn't good right now. Please check the session in the app. Bye.", voice: "Sorry, the line isn't good right now. Please check the session in the app. Bye." };
}

// ───────────────────────── one turn

export interface TurnInput {
  db: Pick<Db, 'rpc' | 'insert'>;
  state: AppState;
  now: Date;
  subject: CallSubject;
  history: CallLine[];
  /** Their latest words; null when the call was just picked up (an older app lets the agent speak first). */
  said: string | null;
  /** What the app keeps from the last turn: the times offered, and what this call already did. */
  pending: unknown;
  /** The app reads the plan out itself, and has buttons to fall back on (2.0 and later). */
  readsPlan: boolean;
}

export interface TurnAnswer {
  heard: string;
  reply: { text: string; voice: string; language: 'en' | 'ur-Latn' };
  action?: {
    type: CallActionType;
    ok: boolean;
    block_id: string | null;
    minutes: number | null;
    date: string | null;
    time: string | null;
    /** What the call was about, a reminder of their own, needs nothing more from the phone. */
    finished: boolean;
  };
  changed: boolean;
  pending: { run_id: ''; summary: ''; offered: string[]; done: string[] } | null;
  end_call: boolean;
}

const ROMAN_URDU = /\b(hai|hain|aap|kar|baje|theek|kya|nahi|mein|ji)\b/i;

/** Which voice reads a line: they may switch language in the middle of a call. */
export const languageOf = (voice: string): 'en' | 'ur-Latn' => (URDU_SCRIPT.test(voice) || ROMAN_URDU.test(voice) ? 'ur-Latn' : 'en');

const ENGLISH = / (?:you|your|it|its|at|for|and|want|would|shall|what|when|sure|ill|im|that|this|with|have|now) /;

/** What is read out. Now and then an English line comes with a voice in Urdu; a phone in English reads the line. */
const aloud = ({ text, voice }: { text: string; voice: string }, romanUrdu: boolean): string =>
  !romanUrdu && URDU_SCRIPT.test(voice) && languageOf(text) === 'en' && ENGLISH.test(` ${plain(text)} `) ? text : voice;

/** What they said → the agent's words, and what was changed. */
export async function callTurn(input: TurnInput, ask: typeof callReply = callReply, script: typeof forVoice = forVoice): Promise<TurnAnswer> {
  const { db, state, now, subject, history, said, pending, readsPlan } = input;
  const { block } = subject;
  const romanUrdu = state.profile.language === 'ur-Latn';
  const offered = offeredFrom(pending);
  const done = doneFrom(pending);
  const scope: CallScope = { subject, items: callItems(state, now, block) };
  // The model hears about their plan and the free times. The usual answers need neither.
  const look = async (): Promise<CallContext> => {
    const free = await db
      .rpc<{ starts_at: string }[]>('free_slots', {
        p_duration_min: block ? Math.round(minutesBetween(block.starts_at, block.ends_at)) : 60,
        p_from: now.toISOString(),
        p_to: new Date(now.getTime() + 48 * 3_600_000).toISOString(),
        p_limit: 200,
        p_ignore: block?.id ?? null,
        p_step_min: 15,
      })
      .catch(() => []);
    return callContext(state, subject, now, pickFreeTimes(free.map((f) => f.starts_at), block), offered, readsPlan);
  };
  let context: Promise<CallContext> | null = null;
  const agent = async (note?: string): Promise<CallReply> => ask(await (context ??= look()), history, said, note);
  let instead = false; // "at 7": the new call replaces the reminder this one is about
  const tidy = (r: CallReply): CallReply => {
    instead = r.action.type === 'move' && onNote(r.action, subject);
    const action = holdRepeat(callAgain(matchOffered(r.action, offered, said), subject), done, said, scope);
    return { ...r, action: action.type === 'plan' && !readsPlan ? { ...action, type: 'none' } : action };
  };
  const run = (a: CallAction) => runCallAction(a, { db, state, now, ...scope });
  const usual = readsPlan && said ? usualAnswer(said, { state, now, subject, history }) : null;
  const known = usual && tidy(usual);
  // the same change a second time in this call: that takes more than the usual words
  const settled = known && known.action.type === 'none' && usual.action.type !== 'none' ? null : known;
  /** A line of the server's own, in the language the agent just used; a word or two ("Okay.") don't tell which. */
  const own = (r: CallReply, line: Question): CallReply => {
    const heard = r.reply_voice || r.reply;
    const { text, voice } = inLanguage(line, languageOf(heard) === 'ur-Latn' || (romanUrdu && heard.trim().split(/\s+/).length < 3));
    return { ...r, reply: text, reply_voice: voice, end_call: false };
  };

  let reply: CallReply;
  let checked = false; // the agent didn't move it, so the app is checking the time they asked for
  try {
    reply = settled ?? tidy(await agent());
    const asked = askedMove(reply, offered, said, scope);
    if (asked) {
      reply = { ...reply, action: asked };
      checked = true;
    }
  } catch (err) {
    // the new app asks again and then leaves it to its buttons; an older one is told goodbye
    if (readsPlan || (err instanceof HttpError && (err.code === 'ai_not_configured' || err.code === 'ai_auth'))) throw err;
    const line = fallbackLine(romanUrdu);
    return { heard: said ?? '', reply: { ...line, language: romanUrdu ? 'ur-Latn' : 'en' }, changed: false, pending: null, end_call: true };
  }

  let outcome = await run(reply.action);
  const offeredNext = outcome.offered ?? [];
  const today = localDate(now, state.profile.timezone);
  const { date, time } = reply.action;
  if (checked && outcome.changed && date && time) {
    // the time they asked for was free after all: say it's done, not what the agent thought
    reply = own(reply, movedLine(date, time, today));
  }
  if (outcome.saved?.line) reply = own(reply, outcome.saved.line);
  else if (outcome.saved) {
    try {
      const again = await agent(
        `Note: it is done. In their plan now: ${outcome.saved.list}. Say exactly that back in one or two short sentences and ask if it is right (action none, end_call false).`,
      );
      reply = { ...again, action: reply.action, end_call: false };
    } catch {
      // what the agent said about it stands
    }
  }
  if (outcome.busy) {
    reply = { ...own(reply, busyLine(outcome.busy)), action: { ...reply.action, type: 'none' } };
  } else if (outcome.taken && date) {
    // they have a time to choose now: stay on the line
    reply = { ...own(reply, takenLine(state.profile.hide_titles ? null : outcome.taken, offeredNext, date, today)), action: { ...reply.action, type: 'none' } };
    outcome = { ok: true, changed: false };
  } else if (!outcome.ok && outcome.problem) {
    // Tell the agent what went wrong: it explains, or picks something that works.
    const failed = reply.action.type;
    try {
      reply = tidy(
        await agent(
          `Note: your action "${failed}" was NOT done, and it can't be done like that: ${outcome.problem}. Don't offer that again. In one or two short sentences tell them, and suggest one option that works (a free time, if there is one) or ask for what is missing, then wait for their answer: action "none", end_call false. Only if they already chose something else that works, do that instead.`,
        ),
      );
      if (reply.action.type === 'none') {
        // they have a question to answer now: stay on the line
        reply = { ...reply, end_call: false };
        outcome = { ok: true, changed: false };
      } else {
        outcome = await run(reply.action);
      }
    } catch {
      // keep the first reply's problem
    }
    if (!outcome.ok) reply = { ...own(reply, COULD_NOT), action: { ...reply.action, type: 'none' } };
  }

  const line = outcome.say ?? { text: reply.reply, voice: reply.reply_voice || reply.reply };
  const action: CallAction = outcome.as && (outcome.as !== 'plan' || readsPlan) ? { ...reply.action, type: outcome.as } : reply.action;
  const doneNow = outcome.changed ? actionKey(action, scope) : null;
  const nextDone = doneNow ? [...done, doneNow] : done;
  const nextOffered = outcome.changed ? [] : offeredNext;
  const voice = aloud(line, romanUrdu);
  const language = languageOf(voice);
  const finished = outcome.ok && (outcome.finished === true || (instead && outcome.changed));
  return {
    heard: strayUrdu(reply.heard || (said ?? '')),
    reply: { text: strayUrdu(line.text), voice: language === 'en' ? voice : await script(voice, line.text), language },
    action: {
      type: action.type,
      ok: outcome.ok,
      block_id: outcome.block_id ?? null,
      minutes: action.minutes ?? null,
      date: outcome.date ?? action.date ?? null,
      time: action.time ?? null,
      finished,
    },
    changed: outcome.changed,
    pending: nextOffered.length || nextDone.length ? { run_id: '', summary: '', offered: nextOffered, done: nextDone } : null,
    // the plan is read out next: they get to answer; what the call was for is settled: nothing more to say
    end_call: (reply.end_call || (finished && !line.text.includes('?'))) && action.type !== 'plan',
  };
}
