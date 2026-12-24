// Times and days the way people say them, for the lines the server composes itself. Each comes
// in English, in Roman Urdu for the screen, and in Urdu script for the voice. The app has its
// own copy (app/src/lib/say.ts), because it speaks without internet too.

import { daysBetween, WEEKDAYS_LONG, weekdayOf } from '../time.ts';
import type { Question } from './questions.ts';

const NUMBERS = (
  'صفر ایک دو تین چار پانچ چھ سات آٹھ نو دس گیارہ بارہ تیرہ چودہ پندرہ سولہ سترہ اٹھارہ انیس ' +
  'بیس اکیس بائیس تئیس چوبیس پچیس چھبیس ستائیس اٹھائیس انتیس تیس اکتیس بتیس تینتیس چونتیس پینتیس چھتیس سینتیس اڑتیس انتالیس ' +
  'چالیس اکتالیس بیالیس تینتالیس چوالیس پینتالیس چھیالیس سینتالیس اڑتالیس انچاس پچاس اکیاون باون ترپن چون پچپن چھپن ستاون اٹھاون انسٹھ ساٹھ'
).split(' ');

/** Up to sixty in words; more than that the voice reads itself. */
export const urduNumber = (n: number): string => NUMBERS[n] ?? String(n);

const partOfDay = (minutes: number): [string, string] =>
  minutes >= 240 && minutes < 720 ? ['subah', 'صبح'] : minutes >= 720 && minutes < 960 ? ['dopahar', 'دوپہر'] : minutes >= 960 && minutes < 1140 ? ['shaam', 'شام'] : ['raat', 'رات'];

/** "8:30 PM" · "raat saade 8 baje" · "رات ساڑھے آٹھ بجے" */
export function sayTime(time: string): Question {
  const [h, m] = time.split(':').map(Number);
  const hour = h % 12 || 12;
  const next = (hour % 12) + 1;
  const [part, urduPart] = partOfDay(h * 60 + m);
  const en = `${hour}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
  const [roman, urdu] = m === 0
    ? [`${hour} baje`, `${urduNumber(hour)} بجے`]
    : m === 15
    ? [`sawa ${hour} baje`, `سوا ${urduNumber(hour)} بجے`]
    : m === 30
    ? hour === 1 ? ['dedh baje', 'ڈیڑھ بجے'] : hour === 2 ? ['dhai baje', 'ڈھائی بجے'] : [`saade ${hour} baje`, `ساڑھے ${urduNumber(hour)} بجے`]
    : m === 45
    ? [`paune ${next} baje`, `پونے ${urduNumber(next)} بجے`]
    : [`${hour} baj kar ${m} minute par`, `${urduNumber(hour)} بج کر ${urduNumber(m)} منٹ پر`];
  return [en, `${part} ${roman}`, `${urduPart} ${urdu}`];
}

/** "10 minutes", "an hour and a half" · "10 minute", "dedh ghante" (as they stand before "baad") */
export function sayLength(minutes: number): Question {
  if (minutes === 60) return ['an hour', '1 ghante', 'ایک گھنٹے'];
  if (minutes === 90) return ['an hour and a half', 'dedh ghante', 'ڈیڑھ گھنٹے'];
  if (minutes > 60 && minutes % 60 === 0) return [`${minutes / 60} hours`, `${minutes / 60} ghante`, `${urduNumber(minutes / 60)} گھنٹے`];
  return [`${minutes} minute${minutes === 1 ? '' : 's'}`, `${minutes} minute`, `${urduNumber(minutes)} منٹ`];
}

const DAYS: Question[] = [
  ['', 'Itwaar', 'اتوار'], ['', 'Peer', 'پیر'], ['', 'Mangal', 'منگل'], ['', 'Budh', 'بدھ'], ['', 'Jumeraat', 'جمعرات'], ['', 'Jumma', 'جمعہ'], ['', 'Hafta', 'ہفتہ'],
];

/** "today at 6 PM", "tomorrow at 8 PM", "on Friday at 9 AM" · "aaj shaam 6 baje", "Jumma ko subah 9 baje" */
export function sayWhen(date: string, time: string, today: string): Question {
  const [en, roman, urdu] = sayTime(time);
  const days = daysBetween(today, date);
  if (days === 0) return [`today at ${en}`, `aaj ${roman}`, `آج ${urdu}`];
  if (days === 1) return [`tomorrow at ${en}`, `kal ${roman}`, `کل ${urdu}`];
  const day = DAYS[weekdayOf(date)];
  if (days > 1 && days < 7) return [`on ${WEEKDAYS_LONG[weekdayOf(date)]} at ${en}`, `${day[1]} ko ${roman}`, `${day[2]} کو ${urdu}`];
  const [, month, dayOfMonth] = date.split('-').map(Number);
  const on = `${dayOfMonth}/${month}`;
  return [`on ${WEEKDAYS_LONG[weekdayOf(date)]} ${on} at ${en}`, `${day[1]} ${on} ko ${roman}`, `${day[2]} ${on} کو ${urdu}`];
}

export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What they call something, on a card and in their plan: "gym" is "Gym", "iPhone repair" stays. */
export const titled = (s: string): string => (/^\p{Ll}\p{Lu}/u.test(s) ? s : capital(s));

/** One line of a call: what stands on the screen, and what the voice reads. */
export const inLanguage = ([en, roman, urdu]: Question, inUrdu: boolean): { text: string; voice: string } =>
  inUrdu ? { text: capital(roman), voice: urdu } : { text: capital(en), voice: capital(en) };
