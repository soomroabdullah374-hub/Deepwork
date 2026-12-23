// How DeepWork talks on the phone: times, lengths and days the way people say them, and what
// it says when you pick up. Everything comes twice: `text` for the screen (English or Roman
// Urdu) and `tts` for the voice (Urdu script for Urdu). Composed here on the phone, so a call
// speaks at once and also without internet.

import { agenda, dayOfCall, type DayReminder, type DayToTell, dayToTell, freeGaps, remindersOn, shownTitle, wholeDay } from './agenda';
import type { Line } from './conversation';
import type { PhoneAlarm } from './plan';
import { addDays, daysBetween, localDate, localTime, minutesBetween, MONTHS_LONG, timeToMinutes, WEEKDAYS_LONG, weekdayOf } from './time';
import type { AppState, AssistantPlan, Block, Profile } from './types';

export type CallLanguage = Profile['language'];

// ----- building blocks

const URDU_NUMBERS = (
  'صفر ایک دو تین چار پانچ چھ سات آٹھ نو دس گیارہ بارہ تیرہ چودہ پندرہ سولہ سترہ اٹھارہ انیس ' +
  'بیس اکیس بائیس تئیس چوبیس پچیس چھبیس ستائیس اٹھائیس انتیس تیس اکتیس بتیس تینتیس چونتیس پینتیس چھتیس سینتیس اڑتیس انتالیس ' +
  'چالیس اکتالیس بیالیس تینتالیس چوالیس پینتالیس چھیالیس سینتالیس اڑتالیس انچاس پچاس اکیاون باون ترپن چون پچپن چھپن ستاون اٹھاون انسٹھ'
).split(' ');
const number = (n: number): Line => ({ text: String(n), tts: URDU_NUMBERS[n] ?? String(n) });

const same = (text: string): Line => ({ text, tts: text });

/** Fills `{name}` in both copies of a sentence. */
function fill(text: string, tts: string, parts: Record<string, Line | string> = {}): Line {
  const put = (sentence: string, side: 'text' | 'tts') =>
    sentence.replace(/\{(\w+)\}/g, (_, key: string) => {
      const part = parts[key] ?? '';
      return typeof part === 'string' ? part : part[side];
    });
  return { text: put(text, 'text'), tts: put(tts, 'tts') };
}

const capital = (l: Line): Line => ({ text: l.text.charAt(0).toUpperCase() + l.text.slice(1), tts: l.tts });

const join = (...lines: (Line | null)[]): Line => {
  const all = lines.filter((l): l is Line => l !== null);
  return { text: all.map((l) => l.text).join(' '), tts: all.map((l) => l.tts).join(' ') };
};

// ----- times

function partOfDay(minutes: number): Line {
  if (minutes >= 4 * 60 && minutes < 12 * 60) return { text: 'subah', tts: 'صبح' };
  if (minutes >= 12 * 60 && minutes < 16 * 60) return { text: 'dopahar', tts: 'دوپہر' };
  if (minutes >= 16 * 60 && minutes < 19 * 60) return { text: 'shaam', tts: 'شام' };
  return { text: 'raat', tts: 'رات' };
}

/** "8:30 PM" · "raat saade 8 baje" */
export function sayTime(time: string, language: CallLanguage): Line {
  const total = timeToMinutes(time);
  const [h, m] = [Math.floor(total / 60), total % 60];
  const hour = h % 12 || 12;
  if (language === 'en') return same(`${hour}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`);
  const part = partOfDay(total);
  const n = number(hour);
  switch (m) {
    case 0:
      return fill('{part} {n} baje', '{part} {n} بجے', { part, n });
    case 15:
      return fill('{part} sawa {n} baje', '{part} سوا {n} بجے', { part, n });
    case 30:
      if (hour === 1) return fill('{part} dedh baje', '{part} ڈیڑھ بجے', { part });
      if (hour === 2) return fill('{part} dhai baje', '{part} ڈھائی بجے', { part });
      return fill('{part} saade {n} baje', '{part} ساڑھے {n} بجے', { part, n });
    case 45:
      return fill('{part} paune {n} baje', '{part} پونے {n} بجے', { part, n: number((hour % 12) + 1) });
    default:
      return fill('{part} {n} baj kar {m} minute', '{part} {n} بج کر {m} منٹ', { part, n, m: number(m) });
  }
}

/** "at 8 PM" · "raat 8 baje", "raat 8 baj kar 10 minute par" */
export function sayAt(time: string, language: CallLanguage): Line {
  const said = sayTime(time, language);
  if (language === 'en') return same(`at ${said.text}`);
  return timeToMinutes(time) % 15 ? fill('{said} par', '{said} پر', { said }) : said;
}

/** "an hour and a half" · "dedh ghanta" (`of`: before "mein", "ke liye": "dedh ghante") */
export function sayLength(minutes: number, language: CallLanguage, of = false): Line {
  const total = Math.max(0, Math.round(minutes));
  const [h, m] = [Math.floor(total / 60), total % 60];
  if (language === 'en') {
    if (total === 90) return same('an hour and a half');
    const parts = [h ? `${h} hour${h === 1 ? '' : 's'}` : '', m || !h ? `${m} minute${m === 1 ? '' : 's'}` : ''];
    return same(parts.filter(Boolean).join(' '));
  }
  const one = of ? { text: 'ghante', tts: 'گھنٹے' } : { text: 'ghanta', tts: 'گھنٹہ' };
  const many = { text: 'ghante', tts: 'گھنٹے' };
  if (total === 30) return of ? { text: 'aadhe ghante', tts: 'آدھے گھنٹے' } : { text: 'aadha ghanta', tts: 'آدھا گھنٹہ' };
  if (h === 0) return fill('{m} minute', '{m} منٹ', { m: number(m) });
  if (m === 0) return fill('{h} {hours}', '{h} {hours}', { h: number(h), hours: h === 1 ? one : many });
  if (m === 15) return h === 1 ? fill('sawa {hours}', 'سوا {hours}', { hours: one }) : fill('sawa {h} ghante', 'سوا {h} گھنٹے', { h: number(h) });
  if (m === 30) {
    if (h === 1) return fill('dedh {hours}', 'ڈیڑھ {hours}', { hours: one });
    if (h === 2) return { text: 'dhai ghante', tts: 'ڈھائی گھنٹے' };
    return fill('saade {h} ghante', 'ساڑھے {h} گھنٹے', { h: number(h) });
  }
  if (m === 45) return fill('paune {h} ghante', 'پونے {h} گھنٹے', { h: number(h + 1) });
  return fill('{h} {hours} {m} minute', '{h} {hours} {m} منٹ', { h: number(h), m: number(m), hours: h === 1 ? { text: 'ghanta', tts: 'گھنٹہ' } : many });
}

/** "in 10 minutes" · "10 minute mein" */
export function sayIn(minutes: number, language: CallLanguage): Line {
  const length = sayLength(minutes, language, true);
  return language === 'en' ? same(`in ${length.text}`) : fill('{length} mein', '{length} میں', { length });
}

const URDU_DAYS: Line[] = [
  { text: 'Itwaar', tts: 'اتوار' }, { text: 'Peer', tts: 'پیر' }, { text: 'Mangal', tts: 'منگل' }, { text: 'Budh', tts: 'بدھ' },
  { text: 'Jumeraat', tts: 'جمعرات' }, { text: 'Jumma', tts: 'جمعہ' }, { text: 'Hafta', tts: 'ہفتہ' },
];

/** "tomorrow", "on Friday", "yesterday" · "kal", "Jumma ko" */
export function sayDay(date: string, today: string, language: CallLanguage): Line {
  const days = daysBetween(today, date);
  const urdu = language === 'ur-Latn';
  if (days === 0) return urdu ? { text: 'aaj', tts: 'آج' } : same('today');
  if (Math.abs(days) === 1) return urdu ? { text: 'kal', tts: 'کل' } : same(days > 0 ? 'tomorrow' : 'yesterday');
  if (Math.abs(days) < 7) return urdu ? fill('{day} ko', '{day} کو', { day: URDU_DAYS[weekdayOf(date)] }) : same(`on ${WEEKDAYS_LONG[weekdayOf(date)]}`);
  const [, month, day] = date.split('-').map(Number);
  const name = `${day} ${MONTHS_LONG[month - 1]}`;
  return urdu ? fill('{name} ko', '{name} کو', { name }) : same(`on ${name}`);
}

// ----- picking up

/** How many things are read out; the rest is on the screen. */
const READ_OUT = 6;

const hello = (language: CallLanguage, name: string): Line =>
  language === 'en'
    ? same(`Hello${name ? ` ${name}` : ''}, this is DeepWork.`)
    : fill('Assalam-o-alaikum{name}, yeh DeepWork ki call hai.', 'السلام علیکم{name}، یہ ڈیپ ورک کی کال ہے۔', { name: name ? ` ${name}` : '' });

const ASK = {
  ready: { en: same('Are you ready?'), 'ur-Latn': { text: 'Aap tayyar hain?', tts: 'آپ تیار ہیں؟' } },
  start: { en: same('Shall we start?'), 'ur-Latn': { text: 'Shuru karein?', tts: 'شروع کریں؟' } },
  change: { en: same('Anything to change?'), 'ur-Latn': { text: 'Kuch badalna hai?', tts: 'کچھ بدلنا ہے؟' } },
  changeDay: { en: same('Would you like to change anything?'), 'ur-Latn': { text: 'Is mein kuch badalna hai?', tts: 'اس میں کچھ بدلنا ہے؟' } },
  add: { en: same('Shall we add something?'), 'ur-Latn': { text: 'Kuch rakhna hai?', tts: 'کچھ رکھنا ہے؟' } },
  again: { en: same('Shall I remind you again later?'), 'ur-Latn': { text: 'Baad mein dobara yaad dilana hai?', tts: 'بعد میں دوبارہ یاد دلانا ہے؟' } },
} satisfies Record<string, Record<CallLanguage, Line>>;

/** What comes after this one on the same day. */
function next(state: AppState, block: Block, language: CallLanguage): Line {
  const { profile } = state;
  const date = localDate(block.starts_at, profile.timezone);
  const after = agenda(state, date).find((b) => b.id !== block.id && new Date(b.starts_at) >= new Date(block.ends_at));
  if (!after) {
    return language === 'en' ? same('After that there is nothing else today.') : { text: 'Us ke baad aaj aur kuch nahi hai.', tts: 'اس کے بعد آج اور کچھ نہیں ہے۔' };
  }
  const at = sayAt(localTime(after.starts_at, profile.timezone), language);
  const title = shownTitle(after, profile);
  return language === 'en' ? same(`After that you have ${title} ${at.text}.`) : fill('Us ke baad {at} {title} hai.', 'اس کے بعد {at} {title} ہے۔', { at, title });
}

function aboutBlock(state: AppState, block: Block, now: Date): Line[] {
  const { profile } = state;
  const language = profile.language;
  const urdu = language === 'ur-Latn';
  const tz = profile.timezone;
  const session = block.kind === 'session';
  const minutes = Math.round((new Date(block.starts_at).getTime() - now.getTime()) / 60_000);
  const at = sayAt(localTime(block.starts_at, tz), language);
  const soon = sayIn(minutes, language);
  const title = shownTitle(block, profile);
  const until = sayTime(localTime(block.ends_at, tz), language);
  const length = minutesBetween(block.starts_at, block.ends_at);
  const lines: Line[] = [];

  if (session) {
    const hidden = profile.hide_titles;
    const name = urdu ? fill('Aap ka {what}', 'آپ کا {what}', { what: hidden ? { text: 'focus session', tts: 'فوکس سیشن' } : fill('session {title}', 'سیشن {title}', { title }) })
      : same(hidden ? 'our focus session' : `our session ${title}`);
    const forLength = sayLength(length, language, true);
    if (minutes > 0) {
      lines.push(urdu
        ? fill('{name} {soon} hai, {at}, {forLength} ke liye.', '{name} {soon} ہے، {at}، {forLength} کے لیے۔', { name, soon, at, forLength })
        : same(`Y${name.text} starts ${soon.text}, ${at.text}, for ${forLength.text}.`));
    } else {
      lines.push(urdu
        ? fill('{name} shuru karne ka waqt ho gaya hai, {forLength} ke liye.', '{name} شروع کرنے کا وقت ہو گیا ہے، {forLength} کے لیے۔', { name, forLength })
        : same(`It is time for y${name.text}, for ${forLength.text}.`));
    }
  } else if (minutes > 0) {
    lines.push(urdu
      ? fill('{title} {soon} hai, {at}, {until} tak.', '{title} {soon} ہے، {at}، {until} تک۔', { title, soon, at, until })
      : same(`${title} is ${soon.text}, ${at.text}, until ${until.text}.`));
  } else {
    lines.push(urdu
      ? fill('{title} ka waqt ho gaya hai, {until} tak.', '{title} کا وقت ہو گیا ہے، {until} تک۔', { title, until })
      : same(`It is time for ${title}, until ${until.text}.`));
  }

  const note = profile.hide_titles ? null : state.commitments.find((c) => c.id === block.commitment_id)?.note?.trim();
  if (note) lines.push(urdu ? fill('Aap ka note hai: {note}.', 'آپ کا نوٹ ہے: {note}۔', { note }) : same(`Your note says: ${note.replace(/\.$/, '')}.`));
  lines.push(next(state, block, language));
  lines.push((!session ? ASK.change : minutes > 0 ? ASK.ready : ASK.start)[language]);
  return lines;
}

/** Your own reminders of a day in one sentence; `also`: after what is on the calendar. */
function sayReminders(reminders: DayReminder[], day: Line, also: boolean, { language, timezone: tz }: Pick<Profile, 'language' | 'timezone'>): Line {
  const urdu = language === 'ur-Latn';
  const n = reminders.length;
  const at = (r: DayReminder) => sayAt(localTime(r.at, tz), language);
  if (n === 1) {
    const parts = { day: also ? { text: 'aur', tts: 'اور' } : day, at: at(reminders[0]), title: reminders[0].title };
    return urdu
      ? capital(fill('{day} {at} aap ka reminder hai: {title}.', '{day} {at} آپ کا ریمائنڈر ہے: {title}۔', parts))
      : same(`You ${also ? 'also have a reminder' : `have a reminder ${day.text}`} ${parts.at.text}: ${parts.title}.`);
  }
  const each = reminders.slice(0, READ_OUT).map((r): Line => {
    const when = at(r);
    return urdu ? fill('{title} {when}', '{title} {when}', { title: r.title, when }) : same(`${r.title} ${when.text}`);
  });
  if (n > READ_OUT) each.push(urdu ? fill('{rest} mazeed', '{rest} مزید', { rest: number(n - READ_OUT) }) : same(`${n - READ_OUT} more`));
  const list = (side: 'text' | 'tts', and: string, comma: string) => `${each.slice(0, -1).map((l) => l[side]).join(comma)}${and}${each.at(-1)?.[side]}`;
  return urdu
    ? capital(fill('{day} aap ke {n} reminders hain: {list}.', '{day} آپ کے {n} ریمائنڈر ہیں: {list}۔', {
      day: also ? { text: 'aur', tts: 'اور' } : day, n: number(n), list: { text: list('text', ' aur ', ', '), tts: list('tts', ' اور ', '، ') },
    }))
    : same(`You ${also ? 'also have' : 'have'} ${n} reminders${also ? '' : ` ${day.text}`}: ${list('text', ' and ', ', ')}.`);
}

/** A day, read out one by one: what is on the calendar with its time and how long, then your reminders. */
function readOut(state: AppState, { items, reminders }: Pick<DayToTell, 'items' | 'reminders'>, day: Line, now: Date): Line[] {
  const { profile } = state;
  const language = profile.language;
  const urdu = language === 'ur-Latn';
  const tz = profile.timezone;
  const n = items.length;
  if (!n) return [sayReminders(reminders, day, false, profile)];
  const lines: Line[] = [urdu
    ? capital(fill(`{day} aap ${n === 1 ? 'ka' : 'ke'} {n} kaam ${n === 1 ? 'hai' : 'hain'}.`, `{day} آپ ${n === 1 ? 'کا' : 'کے'} {n} کام ${n === 1 ? 'ہے' : 'ہیں'}۔`, { day, n: number(n) }))
    : same(`You have ${n} thing${n === 1 ? '' : 's'} ${day.text}.`)];
  for (const b of items.slice(0, READ_OUT)) {
    const title = shownTitle(b, profile);
    const at = capital(sayAt(localTime(b.starts_at, tz), language));
    const running = new Date(b.starts_at) <= now;
    const until = sayTime(localTime(b.ends_at, tz), language);
    const length = sayLength(minutesBetween(b.starts_at, b.ends_at), language);
    if (running) {
      lines.push(urdu ? fill('Abhi {title}, {until} tak.', 'ابھی {title}، {until} تک۔', { title, until }) : same(`Right now, ${title}, until ${until.text}.`));
    } else if (b.kind === 'session') {
      lines.push(urdu ? fill('{at} {title}, {length}.', '{at} {title}، {length}۔', { at, title, length }) : same(`${at.text}, ${title}, for ${length.text}.`));
    } else {
      lines.push(urdu ? fill('{at} {title}, {until} tak.', '{at} {title}، {until} تک۔', { at, title, until }) : same(`${at.text}, ${title}, until ${until.text}.`));
    }
  }
  if (n > READ_OUT) {
    const rest = number(n - READ_OUT);
    lines.push(urdu ? fill('Aur {rest} kaam mazeed.', 'اور {rest} کام مزید۔', { rest }) : same(`And ${rest.text} more.`));
  }
  if (reminders.length) lines.push(sayReminders(reminders, day, true, profile));
  return lines;
}

const anything = (day: Pick<DayToTell, 'items' | 'reminders'>): boolean => day.items.length + day.reminders.length > 0;

const nothingLeft = (language: CallLanguage): Line =>
  language === 'en' ? same('There is nothing on your plan for the rest of today.') : { text: 'Aaj ab aap ke plan mein kuch nahi hai.', tts: 'آج اب آپ کے پلان میں کچھ نہیں ہے۔' };

/** The day worth telling now: the rest of today, or tomorrow once today is over. */
export function sayDayPlan(state: AppState, now: Date): Line[] {
  const { language, timezone } = state.profile;
  const day = dayToTell(state, now);
  if (anything(day)) return readOut(state, day, sayDay(day.date, localDate(now, timezone), language), now);
  if (day.today) return [nothingLeft(language)];
  return [language === 'en' ? same('There is nothing on your plan for tomorrow yet.') : { text: 'Kal ke liye abhi kuch nahi hai.', tts: 'کل کے لیے ابھی کچھ نہیں ہے۔' }];
}

/** How far ahead the plan is booked. */
const BOOKED_DAYS = 14;

/** The day they asked about ("kal ka plan kya hai?"); null or a day that is over: today. */
export function sayPlanFor(state: AppState, asked: string | null | undefined, now: Date): Line[] {
  const { language, timezone } = state.profile;
  const urdu = language === 'ur-Latn';
  const today = localDate(now, timezone);
  const date = asked && asked > today ? asked : today;
  const there = wholeDay(state, date, now);
  const day = sayDay(date, today, language);
  if (anything(there)) return readOut(state, there, day, now);
  if (date === today) return [nothingLeft(language)];
  if (daysBetween(today, date) >= BOOKED_DAYS) {
    return [urdu
      ? { text: 'Itna aage ka plan abhi nahi bana. Main agle do hafte tak ka bata sakta hoon.', tts: 'اتنا آگے کا پلان ابھی نہیں بنا۔ میں اگلے دو ہفتے تک کا بتا سکتا ہوں۔' }
      : same("That is too far ahead. I can tell you your plan for the next two weeks.")];
  }
  return [urdu ? capital(fill('{day} aap ke plan mein abhi kuch nahi hai.', '{day} آپ کے پلان میں ابھی کچھ نہیں ہے۔', { day })) : same(`You have nothing planned ${day.text}.`)];
}

/** "You are free until 2 PM, and after 9:30 PM." */
function sayFree(state: AppState, date: string, now: Date): Line {
  const { language, timezone: tz } = state.profile;
  const urdu = language === 'ur-Latn';
  const day = sayDay(date, localDate(now, tz), language);
  const gaps = freeGaps(state, date, now);
  if (!gaps.length) return urdu ? capital(fill('{day} khaali waqt nahi hai.', '{day} خالی وقت نہیں ہے۔', { day })) : same(`There is no free time ${day.text}.`);
  const pieces = gaps.slice(0, 3).map((g): Line => {
    const from = sayTime(localTime(g.from, tz), language);
    const to = sayTime(localTime(g.to, tz), language);
    const already = g.from.getTime() <= now.getTime();
    if (g.last && already) return urdu ? { text: 'ab se din bhar', tts: 'اب سے دن بھر' } : same('for the rest of the day');
    if (g.last) return urdu ? fill('{from} ke baad', '{from} کے بعد', { from }) : same(`after ${from.text}`);
    if (already) return urdu ? fill('{to} tak', '{to} تک', { to }) : same(`until ${to.text}`);
    return urdu ? fill('{from} se {to} tak', '{from} سے {to} تک', { from, to }) : same(`from ${from.text} to ${to.text}`);
  });
  const list = (side: 'text' | 'tts', and: string, comma: string) =>
    pieces.length === 1 ? pieces[0][side] : `${pieces.slice(0, -1).map((p) => p[side]).join(comma)}${and}${pieces.at(-1)?.[side]}`;
  return urdu
    ? fill('Aap {when} free hain.', 'آپ {when} فارغ ہیں۔', { when: { text: list('text', ' aur ', ', '), tts: list('tts', ' اور ', '، ') } })
    : same(`You are free ${list('text', ' and ', ', ')}.`);
}

/** How the sessions of days that are over went. */
function sayWent(state: AppState, from: string, until: string, now: Date): Line {
  const { language, timezone: tz } = state.profile;
  const urdu = language === 'ur-Latn';
  const today = localDate(now, tz);
  const over = state.blocks.filter((b) => {
    const date = localDate(b.starts_at, tz);
    return b.kind === 'session' && date >= from && date <= until && (b.status === 'done' || b.status === 'missed' || b.status === 'skipped');
  });
  const done = over.filter((b) => b.status === 'done');
  const day = from === until ? sayDay(from, today, language) : urdu ? fill('{day} se ab tak', '{day} سے اب تک', { day: weekday(from, language) }) : same(`since ${weekday(from, language).text}`);
  if (!over.length) return urdu ? capital(fill('{day} koi session nahi tha.', '{day} کوئی سیشن نہیں تھا۔', { day })) : same(`There were no sessions ${day.text}.`);
  const minutes = done.reduce((sum, b) => sum + (b.minutes_done ?? minutesBetween(b.starts_at, b.ends_at)), 0);
  const parts = { day, all: number(over.length), done: number(done.length), length: sayLength(minutes, language) };
  if (!done.length) return urdu ? capital(fill('{day} {all} session the, magar koi nahi hua.', '{day} {all} سیشن تھے، مگر کوئی نہیں ہوا۔', parts)) : same(`${over.length} session${over.length === 1 ? ' was' : 's were'} planned ${day.text}, and none was done.`);
  return urdu
    ? capital(fill('{day} aap ne {all} mein se {done} session kiye, yani {length}.', '{day} آپ نے {all} میں سے {done} سیشن کیے، یعنی {length}۔', parts))
    : same(`You did ${done.length} of ${over.length} session${over.length === 1 ? '' : 's'} ${day.text}, ${parts.length.text} in all.`);
}

const weekday = (date: string, language: CallLanguage): Line => (language === 'en' ? same(WEEKDAYS_LONG[weekdayOf(date)]) : URDU_DAYS[weekdayOf(date)]);

/** Several days in short; the list itself is on the screen. */
function sayDays(state: AppState, from: string, until: string, now: Date): Line {
  const { profile } = state;
  const { language, timezone: tz } = profile;
  const urdu = language === 'ur-Latn';
  const today = localDate(now, tz);
  const items: Block[] = [];
  let reminders = 0;
  for (let date = from; date <= until; date = addDays(date, 1)) {
    items.push(...agenda(state, date, now));
    reminders += remindersOn(state, date, now).length;
  }
  const days = { from: from === today ? sayDay(from, today, language) : weekday(from, language), until: weekday(until, language) };
  if (!items.length) {
    if (reminders) {
      return urdu
        ? capital(fill(`{from} se {until} tak {n} ${reminders === 1 ? 'reminder hai' : 'reminders hain'}, aur calendar par kuch nahi.`, `{from} سے {until} تک {n} ریمائنڈر ${reminders === 1 ? 'ہے' : 'ہیں'}، اور کیلنڈر پر کچھ نہیں۔`, { ...days, n: number(reminders) }))
        : same(`You have ${reminders} reminder${reminders === 1 ? '' : 's'} from ${days.from.text} to ${days.until.text}, and nothing on the calendar.`);
    }
    return urdu ? capital(fill('{from} se {until} tak kuch nahi hai.', '{from} سے {until} تک کچھ نہیں ہے۔', days)) : same(`There is nothing from ${days.from.text} to ${days.until.text}.`);
  }
  const n = items.length;
  const first = items.find((b) => new Date(b.starts_at) > now) ?? items[0];
  const next = {
    day: sayDay(localDate(first.starts_at, tz), today, language),
    at: sayAt(localTime(first.starts_at, tz), language),
    title: shownTitle(first, profile),
  };
  const all = urdu
    ? capital(fill(`{from} se {until} tak aap ${n === 1 ? 'ka' : 'ke'} {n} kaam ${n === 1 ? 'hai' : 'hain'}. Pehla {day} {at}, {title}.`, `{from} سے {until} تک آپ ${n === 1 ? 'کا' : 'کے'} {n} کام ${n === 1 ? 'ہے' : 'ہیں'}۔ پہلا {day} {at}، {title}۔`, { ...days, ...next, n: number(n) }))
    : same(`You have ${n} thing${n === 1 ? '' : 's'} from ${days.from.text} to ${days.until.text}. The first is ${next.title}, ${next.day.text} ${next.at.text}.`);
  if (!reminders) return all;
  return join(all, urdu
    ? fill(`Aur {n} ${reminders === 1 ? 'reminder' : 'reminders'} bhi.`, 'اور {n} ریمائنڈر بھی۔', { n: number(reminders) })
    : same(`You also have ${reminders} reminder${reminders === 1 ? '' : 's'}.`));
}

/** What they asked to see on the assistant's screen: a day and when they are free, several days in short, or how it went. */
export function sayAsked(state: AppState, from: string, until: string | null | undefined, now: Date): Line {
  const today = localDate(now, state.profile.timezone);
  const last = until && until > from ? until : from;
  if (last < today) return sayWent(state, from, last, now);
  if (from < today) return join(sayWent(state, from, today, now), last > today ? sayDays(state, today, last, now) : join(...sayPlanFor(state, today, now)));
  if (last > from) return sayDays(state, from, last, now);
  const items = agenda(state, from, now);
  return join(...sayPlanFor(state, from, now), items.length ? sayFree(state, from, now) : null);
}

/** The day or days a plan of the assistant shows, in words and in the language of its reply. */
export function tellAsked(plan: AssistantPlan, state: AppState, now: Date): Line | null {
  const asked = plan.actions.find((a) => a.type === 'show_schedule' && a.status === 'info');
  if (!asked?.local_date) return null;
  const language = plan.reply_language === 'en' ? 'en' : 'ur-Latn';
  const said = sayAsked({ ...state, profile: { ...state.profile, language } }, asked.local_date, asked.until_date, now);
  return plan.reply_language === 'ur' ? { text: said.tts, tts: said.tts } : said;
}

/** The answer to "what is on my plan?" on a call: the day, and then it is their turn. */
export const tellPlan = (state: AppState, asked: string | null | undefined, now: Date): Line =>
  join(...sayPlanFor(state, asked, now), ASK.changeDay[state.profile.language]);

/** The first thing DeepWork says on a call. */
export function opening(call: PhoneAlarm, state: AppState | null, now: Date): Line {
  const language = state?.profile.language ?? 'en';
  const urdu = language === 'ur-Latn';
  const greeting = hello(language, state?.profile.display_name.trim().split(/\s+/)[0] ?? '');
  const plain = join(greeting, same(`${call.title}.`), ASK.change[language]);
  if (!state) return plain;

  if (call.about === 'test') {
    return join(greeting, urdu
      ? { text: 'Yeh test call hai, aur aap tak theek pahunch rahi hai. Ab kuch bol kar dekhein, jaise: mera aaj ka plan kya hai?', tts: 'یہ ٹیسٹ کال ہے، اور آپ تک ٹھیک پہنچ رہی ہے۔ اب کچھ بول کر دیکھیں، جیسے: میرا آج کا پلان کیا ہے؟' }
      : same("This is a test call, and it is coming through fine. Now say something, for example: what is on my plan today?"));
  }
  if (call.about === 'note') {
    const time = call.starts_at ?? call.at;
    const at = sayAt(localTime(time, state.profile.timezone), language);
    const minutes = Math.round((time - now.getTime()) / 60_000);
    if (minutes > 0) {
      const soon = sayIn(minutes, language);
      return join(greeting, urdu
        ? fill('{soon}, {at}, aap ka reminder hai: {title}.', '{soon}، {at}، آپ کا ریمائنڈر ہے: {title}۔', { soon, at, title: call.title })
        : same(`Your reminder is ${soon.text}, ${at.text}: ${call.title}.`), ASK.again[language]);
    }
    return join(greeting, urdu
      ? fill('Aap ne {at} yaad dilane ko kaha tha: {title}.', 'آپ نے {at} یاد دلانے کو کہا تھا: {title}۔', { at, title: call.title })
      : same(`You asked me to remind you ${at.text}: ${call.title}.`), ASK.again[language]);
  }
  if (call.about === 'day') {
    const day = dayOfCall(state, call.date, now);
    // the day it was asked for ("tell me about Friday"), else what is worth telling now
    const told = day.date === call.date && !day.today ? sayPlanFor(state, day.date, now) : sayDayPlan(state, now);
    return join(greeting, ...told, (anything(day) ? ASK.changeDay : ASK.add)[language]);
  }
  const block = state.blocks.find((b) => b.id === call.block_id);
  return block ? join(greeting, ...aboutBlock(state, block, now)) : plain;
}

// ----- after a button, and when talking is not possible

export type ClosingKey = 'start' | 'snooze' | 'skip' | 'done' | 'ok' | 'again';

/** What it says after one of the buttons on the call; `time` is the new time after "later". */
export function closing(key: ClosingKey, language: CallLanguage, time?: string): Line {
  const urdu = language === 'ur-Latn';
  switch (key) {
    case 'start':
      return urdu ? { text: 'Bohat khoob, shuru karte hain.', tts: 'بہت خوب، شروع کرتے ہیں۔' } : same("Great, let's start.");
    case 'snooze': {
      if (!time) return urdu ? { text: 'Theek hai, 10 minute baad.', tts: 'ٹھیک ہے، دس منٹ بعد۔' } : same('Okay, 10 minutes later.');
      const at = sayAt(time, language);
      return urdu ? fill('Theek hai, ab yeh {at} hai.', 'ٹھیک ہے، اب یہ {at} ہے۔', { at }) : same(`Okay, it is now ${at.text}.`);
    }
    case 'skip':
      return urdu ? { text: 'Theek hai, aaj ke liye chhor dete hain. Allah Hafiz.', tts: 'ٹھیک ہے، آج کے لیے چھوڑ دیتے ہیں۔ اللہ حافظ۔' } : same("Okay, we'll leave it for today. Bye.");
    case 'done':
      return urdu ? { text: 'Bohat khoob. Allah Hafiz.', tts: 'بہت خوب۔ اللہ حافظ۔' } : same('Well done. Bye.');
    case 'again':
      return urdu ? { text: 'Theek hai, 10 minute baad dobara call aayegi.', tts: 'ٹھیک ہے، دس منٹ بعد دوبارہ کال آئے گی۔' } : same("Okay, I'll call again in 10 minutes.");
    case 'ok':
      return urdu ? { text: 'Theek hai. Allah Hafiz.', tts: 'ٹھیک ہے۔ اللہ حافظ۔' } : same('Okay. Bye.');
  }
}

export const NO_INTERNET: Record<CallLanguage, Line> = {
  en: same("There is no internet right now, so I can't hear your answer. Please use the buttons below."),
  'ur-Latn': { text: 'Abhi internet nahi hai, is liye aap ki baat sunai nahi degi. Neeche ke button se bata dein.', tts: 'ابھی انٹرنیٹ نہیں ہے، اس لیے آپ کی بات سنائی نہیں دے گی۔ نیچے کے بٹن سے بتا دیں۔' },
};

export const NO_MICROPHONE: Record<CallLanguage, Line> = {
  en: same("DeepWork may not use the microphone yet, so I can't hear you. Please use the buttons below."),
  'ur-Latn': { text: 'DeepWork ko microphone ki ijazat nahi hai, is liye aap ki awaaz nahi aa rahi. Neeche ke button se bata dein.', tts: 'ڈیپ ورک کو مائیکروفون کی اجازت نہیں ہے، اس لیے آپ کی آواز نہیں آ رہی۔ نیچے کے بٹن سے بتا دیں۔' },
};

/** Asked for the plan on a phone that has never loaded it. */
export const NO_PLAN: Record<CallLanguage, Line> = {
  en: same("I don't have your plan on this phone yet. Please open the app once."),
  'ur-Latn': { text: 'Aap ka plan abhi is phone par nahi hai. Ek dafa app khol lein.', tts: 'آپ کا پلان ابھی اس فون پر نہیں ہے۔ ایک دفعہ ایپ کھول لیں۔' },
};

/** The server had trouble once: ask again. */
export const SAY_AGAIN: Record<CallLanguage, Line> = {
  en: same("Sorry, I didn't get that. Could you say it again?"),
  'ur-Latn': { text: 'Maaf kijiye, theek se sunai nahi diya. Dobara bolein?', tts: 'معاف کیجیے، ٹھیک سے سنائی نہیں دیا۔ دوبارہ بولیں؟' },
};

/** And again: the buttons still work. */
export const LINE_BAD: Record<CallLanguage, Line> = {
  en: same("Sorry, the line isn't good right now. Please use the buttons below."),
  'ur-Latn': { text: 'Maaf kijiye, abhi line theek nahi hai. Neeche ke button se bata dein.', tts: 'معاف کیجیے، ابھی لائن ٹھیک نہیں ہے۔ نیچے کے بٹن سے بتا دیں۔' },
};

/** A button asked for a time that something else holds. */
export const taken = (title: string, language: CallLanguage): Line =>
  language === 'en'
    ? same(`That time is taken by ${title}. When should it be instead?`)
    : fill('Us waqt {title} hai. Kis waqt rakhein?', 'اس وقت {title} ہے۔ کس وقت رکھیں؟', { title });
