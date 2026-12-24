// Which day they said, in English, Roman Urdu and Urdu script. The models know these words but are
// now and then a day off with the date ("deep work tomorrow" on the day after), and then the phone
// calls on the wrong day. So the date is held against the words, and the model looks again.

import { addDays, daysBetween, WEEKDAYS_SHORT, weekdayOf } from '../time.ts';
import { plain } from './quick.ts';
import type { Plan, PlanAction } from './schema.ts';

/** Every word stands right before its own date: behind it, it was read as the next one's. */
export function calendarLine(today: string, days = 15): string {
  const words = ['today (aaj) = ', 'tomorrow (kal) = ', 'day after tomorrow (parson) = '];
  return Array.from({ length: days }, (_, i) => {
    const d = addDays(today, i);
    return `${words[i] ?? ''}${WEEKDAYS_SHORT[weekdayOf(d)]} ${d}`;
  }).join(', ');
}

interface SaidDay {
  word: string;
  /** Days from today: "kal" is yesterday too, and "parson" the day before that. */
  near?: number[];
  weekday?: number;
}

const DAYS: [RegExp, Omit<SaidDay, 'word'>][] = [
  [/^(?:todays?|tonights?|aaj|aj|آج)$/, { near: [0] }],
  [/^(?:tomm?orr?ows?|tmrw|tmr|kal|kl|کل)$/, { near: [1, -1] }],
  [/^(?:parson|parso|parsoon|پرسوں)$/, { near: [2, -2] }],
  [/^(?:mon(?:days?)?|peer|somwaa?r|پیر|سوموار)$/, { weekday: 1 }],
  [/^(?:tue(?:s|sdays?)?|mangal|منگل)$/, { weekday: 2 }],
  [/^(?:wed(?:nesdays?)?|budh|بدھ)$/, { weekday: 3 }],
  [/^(?:thu(?:rs?|rsdays?)?|jum[aeiy]*raa?t|جمعرات)$/, { weekday: 4 }],
  [/^(?:fri(?:days?)?|jumm?[ae]h?|جمعہ|جمعے)$/, { weekday: 5 }],
  [/^(?:saturdays?|sanichar)$/, { weekday: 6 }],
  [/^(?:sundays?|itt?waa?r|اتوار)$/, { weekday: 0 }],
];

/** A date, or so many days from another: then any day can be meant. */
const ANY_DAY = [
  / (?:[0-9]+(?:st|nd|rd|th)|taa?reekh|tarikh|date|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) /,
  / (?:تاریخ|جنوری|فروری|مارچ|اپریل|مئی|جون|جولائی|اگست|ستمبر|اکتوبر|نومبر|دسمبر) /,
  / (?:[0-9]+|a|the|that|same|next|few|one|two|three|four|five|six|seven|agl[aei]y?|d[ou]o?sra?[aey]*|usi|us|ek|do|teen|cha+r|pa+nch) (?:days?|din|dino|dinon|roz) /,
  / (?:days?|din|dino|dinon|دن|دنوں) (?:ke |k |kay |کے )?(?:later|before|after|earlier|ahead|early|baad|bad|pehl[aeiy]+|بعد|پہلے) /,
  / (?:[0-9]+|اگلے|دوسرے|اسی|ایک|دو|تین|چار|پانچ) (?:دن|روز) /,
];

const WEEKS = / (?:weeks?|haft[aeo]n?|haftay|ہفت[ہے]|ہفتوں) /;
const EVERY = / (?:every|each|daily|har|roz|roza+na|ہر|روز|روزانہ) /;

/** Their words, with every day in one word of its own. */
const spelled = (said: string): string =>
  ` ${plain(said)} `
    .replace(/ (?:the )?day after tomorrow(?= )/g, ' parson')
    .replace(/ haft[ae]y? ko(?= )| ہفت[ہے] کو(?= )/g, ' saturday')
    // "these days"; "not today"
    .replace(/ aa?j ?kal(?= )| آج ?کل(?= )/g, '')
    .replace(/ not today(?= )| aa?j (?:nahin?|nai|nhi|na|mat)(?= )| آج (?:نہیں|نہ|مت)(?= )/g, '');

/** The days in their words; none when the words leave the day open. */
export function daysSaid(said: string): SaidDay[] {
  const text = spelled(said);
  if (ANY_DAY.some((form) => form.test(text))) return [];
  const weeks = WEEKS.test(text);
  return text.trim().split(' ').flatMap((word) => {
    const day = DAYS.find(([form]) => form.test(word))?.[1];
    // "kal se agle hafte": only the names of days are sure then
    return day && !(weeks && day.near) ? [{ word, ...day }] : [];
  });
}

/** "Call me at ten": not a word about the day. */
export function noDaySaid(said: string): boolean {
  const text = spelled(said);
  return ![...ANY_DAY, WEEKS, EVERY].some((form) => form.test(text)) && !text.trim().split(' ').some((word) => DAYS.some(([form]) => form.test(word)));
}

/** A date from the model, and the days it can stand for. */
interface Given {
  date: string;
  /** At night it is still the evening before: "tonight at 1". */
  night?: boolean;
  /** Something weekly starts on its first day after today. */
  weekly?: boolean;
}

const isDay = (day: SaidDay, g: Given, today: string): boolean => {
  const dates = g.night ? [g.date, addDays(g.date, -1)] : [g.date];
  if (day.weekday !== undefined) return dates.some((d) => weekdayOf(d) === day.weekday);
  return day.near!.some((n) => dates.includes(addDays(today, n)) || (g.weekly && n === 0 && g.date === addDays(today, 1)));
};

export const dated = (d: string) => `${WEEKDAYS_SHORT[weekdayOf(d)]} ${d}`;

/**
 * What to tell the model when it put something on a day they did not name while a day they named
 * is left over. `also`: what else says which days are meant.
 */
export function otherDay(said: string, given: Given[], today: string, also: { dates?: string[]; weekdays?: number[] } = {}): string | null {
  if (!given.length) return null;
  const days = daysSaid(said);
  const off = given.find((g) => !days.some((d) => isDay(d, g, today)));
  const left = days.find((d) =>
    ![...given, ...(also.dates ?? []).map((date) => ({ date }))].some((g) => isDay(d, g, today)) &&
    !(d.weekday !== undefined && also.weekdays?.includes(d.weekday))
  );
  if (!off || !left) return null;
  const meant = left.near
    ? addDays(today, left.near[0])
    : Array.from({ length: 7 }, (_, i) => addDays(today, i + 1)).find((d) => weekdayOf(d) === left.weekday)!;
  return `They said "${left.word}", that is ${dated(meant)}, but you put ${dated(off.date)}. Look again at which day they mean; if yours is right, keep it.`;
}

/** "Peer wala session budh ko": of two days they name, one is where it is now and the other where it goes. */
export function otherMoved(said: string, from: string, to: Given, today: string): string | null {
  const [a, b, more] = daysSaid(said);
  if (!b || more || (a.weekday === b.weekday && a.near?.[0] === b.near?.[0])) return null;
  const now = { date: from };
  if ((isDay(a, now, today) && isDay(b, to, today)) || (isDay(b, now, today) && isDay(a, to, today))) return null;
  return `They named two days, "${a.word}" and "${b.word}": the day it is on now and the day it goes to. Yours is on ${dated(from)} now and goes to ${dated(to.date)}. Look again at which one they mean; if yours is right, keep it.`;
}

const ON_A_DAY = new Set<PlanAction['type']>([
  'add_commitment', 'add_session', 'move_session', 'add_reminder', 'delete_commitment', 'set_alerts', 'add_goal', 'show_schedule',
]);

/** The same for a whole plan. */
export function planOnOtherDay(plan: Plan, said: string, today: string): string | null {
  const given = plan.actions.filter((a) => ON_A_DAY.has(a.type)).flatMap((a): Given[] => {
    const at = a.start_local ?? a.from_date;
    if (!at) return [];
    const night = a.type !== 'show_schedule' && !!a.start_local && a.start_local.slice(11) < '05:00';
    return [{ date: at.slice(0, 10), night, weekly: !!a.repeat_weekdays?.length }];
  });
  return otherDay(said, given, today, {
    dates: plan.actions.flatMap((a) => [a.from_date, a.until_date].filter((d): d is string => !!d)),
    weekdays: plan.actions.flatMap((a) => [...(a.repeat_weekdays ?? []), ...(a.rule?.weekdays ?? [])]),
  });
}

const PAST = / (?:last|past|previous|yesterday|earlier|ago|did|was|were|had|missed|pichl[a-z]+|pechl[a-z]+|guz[a-z]*r[a-z]*|tha|thi|پچھل[اےی]|گزشتہ|گزر[اےی]|تھا|تھی|تھے) /;

/** "15 January", said in December, is the coming one: the models now and then write the year that is ending. */
export function comingYear(date: string, today: string): string {
  // less than half a year back it may be meant: "last week", "the session I missed"
  if (daysBetween(date, today) <= 183) return date;
  const year = Number(today.slice(0, 4)) + (date.slice(5) < today.slice(5) ? 1 : 0);
  return addDays(`${year}${date.slice(4)}`, 0); // 29 February only where there is one
}

/** The same for a whole plan, unless they are looking back. */
export function inComingYear(plan: Plan, said: string, today: string): Plan {
  const back = PAST.test(` ${plain(said)} `);
  return {
    ...plan,
    actions: plan.actions.map((a) => {
      if (back && a.type === 'show_schedule') return a;
      const out = { ...a };
      if (a.start_local) out.start_local = `${comingYear(a.start_local.slice(0, 10), today)}${a.start_local.slice(10)}`;
      if (a.from_date) out.from_date = comingYear(a.from_date, today);
      if (a.until_date) out.until_date = comingYear(a.until_date, today);
      return out;
    }),
  };
}

/** "Show me my week" begins today, not on some day behind us, and is as long as it was meant to be. */
export function weekFromToday(plan: Plan, said: string, today: string): Plan {
  if (PAST.test(` ${plain(said)} `)) return plan;
  return {
    ...plan,
    actions: plan.actions.map((a) => {
      const from = a.start_local?.slice(0, 10);
      if (a.type !== 'show_schedule' || !from || !a.until_date || from >= today || a.until_date <= from) return a;
      return { ...a, start_local: `${today}T00:00`, until_date: addDays(a.until_date, daysBetween(from, today)) };
    }),
  };
}
