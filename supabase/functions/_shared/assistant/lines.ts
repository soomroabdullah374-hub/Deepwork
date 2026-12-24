// What a call says about a change by itself: moved, saved, taken, no room for it now. The
// server knows these for certain, and another round to the model would cost one more of the
// day's requests and two more seconds of silence on the phone.

import { localDate, localTime } from '../time.ts';
import type { Question } from './questions.ts';
import type { ResolvedAction } from './resolve.ts';
import { capital, sayTime, sayWhen } from './saying.ts';

/** One sentence after another. */
const join = (...lines: Question[]): Question => [lines.map((l) => l[0]).join(' '), lines.map((l) => l[1]).join(' '), lines.map((l) => l[2]).join(' ')];
const MORE: Question = ['Anything else?', 'Aur kuch?', 'اور کچھ؟'];

/** It is at the time they asked for. */
export function movedLine(date: string, time: string, today: string): Question {
  const [en, roman, urdu] = sayWhen(date, time, today);
  return join([`Done, it is ${en} now.`, `Theek hai, ${roman} kar diya.`, `ٹھیک ہے، ${urdu} کر دیا۔`], MORE);
}

/** Something else is there. `title`: null when nobody around them should hear it; `free`: the times near it, "2026-10-26T17:30". */
export function takenLine(title: string | null, free: string[], date: string, today: string): Question {
  const taken: Question = title
    ? [`${title} is at that time.`, `Us waqt ${title} hai.`, `اس وقت ${title} ہے۔`]
    : ['That time is taken.', 'Woh waqt khaali nahi.', 'وہ وقت خالی نہیں۔'];
  const [a, b] = free.map((at): Question => {
    const [day, time] = at.split('T');
    const [en, roman, urdu] = day === date ? sayTime(time) : sayWhen(day, time, today);
    return [en.replace(/^on /, ''), roman, urdu];
  });
  if (!a) return join(taken, ['Which other time?', 'Koi aur time bataiye?', 'کوئی اور ٹائم بتائیے؟']);
  return join(taken, b
    ? [`${capital(a[0])} or ${b[0]} is free. Which one?`, `${capital(a[1])} ya ${b[1]} khaali hai. Kaun sa rakhein?`, `${a[2]} یا ${b[2]} خالی ہے۔ کون سا رکھیں؟`]
    : [`${capital(a[0])} is free. Is that okay?`, `${capital(a[1])} khaali hai. Yeh theek hai?`, `${a[2]} خالی ہے۔ یہ ٹھیک ہے؟`]);
}

/** What was put on their plan, or null when that takes more than its name, day and time. */
export function savedLine(changes: ResolvedAction[], tz: string, today: string): Question | null {
  const items: Question[] = [];
  for (const c of changes) {
    const placed = ['add_commitment', 'add_session', 'move_session', 'add_reminder'].includes(c.type) && !c.repeat_weekdays?.length;
    if (!placed || !c.title || !c.starts_at) return null;
    const [en, roman, urdu] = sayWhen(localDate(c.starts_at, tz), localTime(c.starts_at, tz), today);
    items.push([`${c.title}, ${en}`, `${c.title}, ${roman}`, `${c.title}، ${urdu}`]);
  }
  if (!items.length) return null;
  const all = (i: 0 | 1 | 2, and: string) => items.map((item) => item[i]).join(and);
  return join([`Saved: ${all(0, ', and ')}.`, `Save ho gaya: ${all(1, ', aur ')}.`, `محفوظ ہو گیا: ${all(2, '، اور ')}۔`], MORE);
}

/** No model has room, and what they asked is fine: `seconds` until one has. */
export const busyLine = (seconds: number): Question =>
  seconds <= 90
    ? [
      "Sorry, that isn't saved yet, I'm a little busy. Please say it again in a minute.",
      'Maaf kijiye, yeh abhi save nahi hua, system thora busy hai. Ek minute baad dobara boliye.',
      'معاف کیجیے، یہ ابھی سیو نہیں ہوا، سسٹم تھوڑا بزی ہے۔ ایک منٹ بعد دوبارہ بولیے۔',
    ]
    : [
      "Sorry, I can't save that on a call right now. Please add it in the app.",
      'Maaf kijiye, yeh abhi call par save nahi ho sakta. App mein khud likh dijiye.',
      'معاف کیجیے، یہ ابھی کال پر محفوظ نہیں ہو سکتا۔ ایپ میں خود لکھ دیجیے۔',
    ];

export const COULD_NOT: Question = ["Sorry, I couldn't do that. Another time?", 'Maaf kijiye, yeh nahi ho saka. Koi aur time bataiye?', 'معاف کیجیے، یہ نہیں ہو سکا۔ کوئی اور ٹائم بتائیے؟'];
