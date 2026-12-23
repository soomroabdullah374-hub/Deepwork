import { describe, expect, it } from '@jest/globals';
import { closing, opening, sayAsked, sayAt, sayDay, sayIn, sayLength, sayPlanFor, sayTime, tellAsked, tellPlan } from '../say';
import type { PhoneAlarm } from '../plan';
import type { AppState, AssistantPlan } from '../types';
import { block, commitment, makeState, reminder, TZ } from './fixtures';
import { localToUtc } from '../time';

const both = (l: { text: string; tts: string }) => [l.text, l.tts];
const at = (local: string) => localToUtc(local, TZ);

describe('saying times the way people say them', () => {
  it('in Urdu, with the part of the day and the half hours by name', () => {
    expect(both(sayTime('20:00', 'ur-Latn'))).toEqual(['raat 8 baje', 'رات آٹھ بجے']);
    expect(both(sayTime('09:15', 'ur-Latn'))).toEqual(['subah sawa 9 baje', 'صبح سوا نو بجے']);
    expect(both(sayTime('17:30', 'ur-Latn'))).toEqual(['shaam saade 5 baje', 'شام ساڑھے پانچ بجے']);
    expect(both(sayTime('13:30', 'ur-Latn'))).toEqual(['dopahar dedh baje', 'دوپہر ڈیڑھ بجے']);
    expect(both(sayTime('14:30', 'ur-Latn'))).toEqual(['dopahar dhai baje', 'دوپہر ڈھائی بجے']);
    expect(both(sayTime('18:45', 'ur-Latn'))).toEqual(['shaam paune 7 baje', 'شام پونے سات بجے']);
    expect(both(sayTime('00:00', 'ur-Latn'))).toEqual(['raat 12 baje', 'رات بارہ بجے']);
    expect(both(sayTime('20:10', 'ur-Latn'))).toEqual(['raat 8 baj kar 10 minute', 'رات آٹھ بج کر دس منٹ']);
    expect(both(sayAt('20:10', 'ur-Latn'))).toEqual(['raat 8 baj kar 10 minute par', 'رات آٹھ بج کر دس منٹ پر']);
    expect(sayAt('20:00', 'ur-Latn').text).toBe('raat 8 baje');
  });

  it('in English', () => {
    expect(sayTime('20:00', 'en').tts).toBe('8 PM');
    expect(sayTime('00:05', 'en').text).toBe('12:05 AM');
    expect(sayAt('09:30', 'en').text).toBe('at 9:30 AM');
  });

  it('says how long and how soon', () => {
    expect(both(sayLength(90, 'ur-Latn'))).toEqual(['dedh ghanta', 'ڈیڑھ گھنٹہ']);
    expect(both(sayLength(120, 'ur-Latn'))).toEqual(['2 ghante', 'دو گھنٹے']);
    expect(both(sayLength(150, 'ur-Latn'))).toEqual(['dhai ghante', 'ڈھائی گھنٹے']);
    expect(both(sayLength(80, 'ur-Latn'))).toEqual(['1 ghanta 20 minute', 'ایک گھنٹہ بیس منٹ']);
    expect(both(sayLength(45, 'ur-Latn'))).toEqual(['45 minute', 'پینتالیس منٹ']);
    expect(both(sayIn(10, 'ur-Latn'))).toEqual(['10 minute mein', 'دس منٹ میں']);
    expect(both(sayIn(60, 'ur-Latn'))).toEqual(['1 ghante mein', 'ایک گھنٹے میں']);
    expect(both(sayIn(30, 'ur-Latn'))).toEqual(['aadhe ghante mein', 'آدھے گھنٹے میں']);
    expect(sayLength(90, 'en').text).toBe('an hour and a half');
    expect(sayLength(80, 'en').text).toBe('1 hour 20 minutes');
    expect(sayIn(1, 'en').text).toBe('in 1 minute');
  });

  it('names the day', () => {
    expect(both(sayDay('2026-10-26', '2026-10-25', 'ur-Latn'))).toEqual(['kal', 'کل']);
    expect(both(sayDay('2026-10-30', '2026-10-25', 'ur-Latn'))).toEqual(['Jumma ko', 'جمعہ کو']);
    expect(sayDay('2026-10-30', '2026-10-25', 'en').text).toBe('on Friday');
    expect(sayDay('2026-11-05', '2026-10-25', 'en').text).toBe('on 5 November');
  });
});

const call = (over: Partial<PhoneAlarm>): PhoneAlarm => ({
  id: 'x', kind: 'call', mode: 'call', at: 0, until: 0, title: 'Something', body: '', url: '', group: '', buttons: [], ...over,
});
const urdu = (over: Partial<AppState> = {}): AppState => {
  const s = makeState(over);
  return { ...s, profile: { ...s.profile, language: 'ur-Latn' } };
};

describe('the plan of the day you ask about', () => {
  const now = at('2026-10-25T17:15');
  const plan = (date: string | null, state = makeState()) => sayPlanFor(state, date, now).map((l) => l.text).join(' ');

  it('today, tomorrow or a weekday, exactly as it is on the calendar', () => {
    expect(plan(null)).toBe('You have 1 thing today. At 6 PM, Cloud Data Engineering labs, for 1 hour.');
    expect(plan('2026-10-26')).toBe('You have 2 things tomorrow. At 2 PM, Training class, until 5 PM. At 8 PM, Finish AI Agent portfolio project, for an hour and a half.');
    const wed = makeState({ blocks: [block('w', 'commitment', 'Gym', '2026-10-28T07:00', '2026-10-28T08:00')] });
    expect(plan('2026-10-28', wed)).toBe('You have 1 thing on Wednesday. At 7 AM, Gym, until 8 AM.');
    const ur = sayPlanFor(urdu({ blocks: wed.blocks }), '2026-10-28', now);
    expect(both(ur[0])).toEqual(['Budh ko aap ka 1 kaam hai.', 'بدھ کو آپ کا ایک کام ہے۔']);
    expect(both(ur[1])).toEqual(['Subah 7 baje Gym, subah 8 baje tak.', 'صبح سات بجے Gym، صبح آٹھ بجے تک۔']);
  });

  it('with your own reminders', () => {
    const one = { reminders: [reminder('r1', 'Call Ammi', '18:45', { on_date: '2026-10-25', weekdays: [] })] };
    expect(plan(null, makeState(one))).toBe('You have 1 thing today. At 6 PM, Cloud Data Engineering labs, for 1 hour. You also have a reminder at 6:45 PM: Call Ammi.');
    expect(plan(null, makeState({ ...one, blocks: [] }))).toBe('You have a reminder today at 6:45 PM: Call Ammi.');
    const two = { blocks: [], reminders: [...one.reminders, reminder('r2', 'Medicine', '21:00')] };
    expect(plan(null, makeState(two))).toBe('You have 2 reminders today: Call Ammi at 6:45 PM and Medicine at 9 PM.');
    expect(plan('2026-10-28', makeState(two))).toBe('You have a reminder on Wednesday at 9 PM: Medicine.');
    const ur = (over: Partial<AppState>, date: string | null = null) => sayPlanFor(urdu(over), date, now).slice(-1)[0];
    expect(both(ur(one))).toEqual(['Aur shaam paune 7 baje aap ka reminder hai: Call Ammi.', 'اور شام پونے سات بجے آپ کا ریمائنڈر ہے: Call Ammi۔']);
    expect(both(ur({ ...one, blocks: [] }))).toEqual(['Aaj shaam paune 7 baje aap ka reminder hai: Call Ammi.', 'آج شام پونے سات بجے آپ کا ریمائنڈر ہے: Call Ammi۔']);
    expect(both(ur(two))).toEqual([
      'Aaj aap ke 2 reminders hain: Call Ammi shaam paune 7 baje aur Medicine raat 9 baje.',
      'آج آپ کے دو ریمائنڈر ہیں: Call Ammi شام پونے سات بجے اور Medicine رات نو بجے۔',
    ]);
    expect(ur({ reminders: two.reminders }).text).toBe('Aur aap ke 2 reminders hain: Call Ammi shaam paune 7 baje aur Medicine raat 9 baje.');
  });

  it('says so when there is nothing, or when it is too far ahead', () => {
    expect(plan('2026-10-30')).toBe('You have nothing planned on Friday.');
    expect(plan(null, makeState({ blocks: [] }))).toBe('There is nothing on your plan for the rest of today.');
    expect(plan('2026-12-25')).toContain('too far ahead');
    expect(sayPlanFor(urdu(), '2026-10-30', now)[0].text).toBe('Jumma ko aap ke plan mein abhi kuch nahi hai.');
    // a day that is over means today
    expect(plan('2026-10-24')).toBe(plan(null));
  });

  it('on a call it ends with a question, so you know it is your turn', () => {
    expect(tellPlan(makeState(), '2026-10-26', now).text).toMatch(/hour and a half\. Would you like to change anything\?$/);
    expect(tellPlan(urdu(), '2026-10-26', now).tts).toMatch(/اس میں کچھ بدلنا ہے؟$/);
  });
});

describe('what the assistant says about the days it shows', () => {
  const now = at('2026-10-25T17:15');
  const asked = (from: string, until?: string, state = makeState()) => sayAsked(state, from, until, now);

  it('one day, and when you are free', () => {
    expect(asked('2026-10-26').text).toBe(
      'You have 2 things tomorrow. At 2 PM, Training class, until 5 PM. At 8 PM, Finish AI Agent portfolio project, for an hour and a half. You are free from 7 AM to 2 PM, from 5 PM to 8 PM and after 9:30 PM.',
    );
    expect(asked('2026-10-25').text).toBe('You have 1 thing today. At 6 PM, Cloud Data Engineering labs, for 1 hour. You are free until 6 PM and after 7 PM.');
    const ur = asked('2026-10-26', undefined, urdu());
    expect(ur.text).toMatch(/ Aap subah 7 baje se dopahar 2 baje tak, shaam 5 baje se raat 8 baje tak aur raat saade 9 baje ke baad free hain\.$/);
    expect(ur.tts).toMatch(/ آپ صبح سات بجے سے دوپہر دو بجے تک، شام پانچ بجے سے رات آٹھ بجے تک اور رات ساڑھے نو بجے کے بعد فارغ ہیں۔$/);
  });

  it('an empty day needs no list of free hours', () => {
    expect(asked('2026-10-30').text).toBe('You have nothing planned on Friday.');
  });

  it('says it when nothing is free', () => {
    const full = makeState({ blocks: [block('x', 'commitment', 'Trip', '2026-10-26T06:00', '2026-10-26T23:30')] });
    expect(asked('2026-10-26', undefined, full).text).toBe('You have 1 thing tomorrow. At 6 AM, Trip, until 11:30 PM. There is no free time tomorrow.');
    expect(asked('2026-10-26', undefined, urdu({ blocks: full.blocks })).text).toMatch(/ Kal khaali waqt nahi hai\.$/);
  });

  it('several days in short', () => {
    expect(asked('2026-10-26', '2026-10-28').text).toBe('You have 2 things from Monday to Wednesday. The first is Training class, tomorrow at 2 PM.');
    expect(asked('2026-10-25', '2026-10-31').text).toBe('You have 3 things from today to Saturday. The first is Cloud Data Engineering labs, today at 6 PM.');
    expect(asked('2026-10-28', '2026-10-30').text).toBe('There is nothing from Wednesday to Friday.');
    expect(both(asked('2026-10-26', '2026-10-28', urdu()))).toEqual([
      'Peer se Budh tak aap ke 2 kaam hain. Pehla kal dopahar 2 baje, Training class.',
      'پیر سے بدھ تک آپ کے دو کام ہیں۔ پہلا کل دوپہر دو بجے، Training class۔',
    ]);
  });

  it('how days that are over went', () => {
    expect(asked('2026-10-24').text).toBe('1 session was planned yesterday, and none was done.');
    expect(asked('2026-10-21').text).toBe('You did 1 of 1 session on Wednesday, an hour and a half in all.');
    expect(asked('2026-10-23').text).toBe('There were no sessions on Friday.');
    expect(asked('2026-10-19', '2026-10-24').text).toBe('You did 2 of 3 sessions since Monday, 2 hours 55 minutes in all.');
    expect(both(asked('2026-10-19', '2026-10-24', urdu()))).toEqual([
      'Peer se ab tak aap ne 3 mein se 2 session kiye, yani 2 ghante 55 minute.',
      'پیر سے اب تک آپ نے تین میں سے دو سیشن کیے، یعنی دو گھنٹے پچپن منٹ۔',
    ]);
  });

  it('a week that is half over: how it went, and what comes', () => {
    expect(asked('2026-10-19', '2026-10-25').text).toBe(
      'You did 3 of 4 sessions since Monday, 3 hours 55 minutes in all. You have 1 thing today. At 6 PM, Cloud Data Engineering labs, for 1 hour.',
    );
    expect(asked('2026-10-24', '2026-10-27').text).toBe(
      'You did 1 of 2 sessions since Saturday, 1 hour in all. You have 3 things from today to Tuesday. The first is Cloud Data Engineering labs, today at 6 PM.',
    );
  });

  it('in the language of the reply, whatever the app is set to', () => {
    const plan = (reply_language: AssistantPlan['reply_language'], over: object = {}): AssistantPlan => ({
      run_id: 'r', transcript: '', reply_language, reply_text: '', reply_tts: '', ready: 0,
      actions: [{ index: 0, type: 'show_schedule', status: 'info', summary: 'Your day', local_date: '2026-10-30', ...over }],
    });
    expect(tellAsked(plan('en'), urdu(), now)?.text).toBe('You have nothing planned on Friday.');
    expect(tellAsked(plan('ur-Latn'), makeState(), now)?.text).toBe('Jumma ko aap ke plan mein abhi kuch nahi hai.');
    expect(both(tellAsked(plan('ur'), makeState(), now)!)).toEqual(['جمعہ کو آپ کے پلان میں ابھی کچھ نہیں ہے۔', 'جمعہ کو آپ کے پلان میں ابھی کچھ نہیں ہے۔']);
    expect(tellAsked(plan('en', { status: 'invalid' }), makeState(), now)).toBeNull();
    expect(tellAsked(plan('en', { type: 'add_goal' }), makeState(), now)).toBeNull();
  });
});

describe('what DeepWork says when you pick up', () => {
  it('tells the session, when it is, how long, and what comes after', () => {
    const state = makeState();
    state.blocks.push(block('c_eve', 'commitment', 'Dinner with family', '2026-10-25T21:00', '2026-10-25T22:00'));
    const line = opening(call({ about: 'block', block_id: 's_sun25' }), state, at('2026-10-25T17:50'));
    expect(line.text).toBe(
      'Hello Abdullah, this is DeepWork. Your session Cloud Data Engineering labs starts in 10 minutes, at 6 PM, for 1 hour. After that you have Dinner with family at 9 PM. Are you ready?',
    );
    const ur = opening(call({ about: 'block', block_id: 's_sun25' }), { ...urdu(), blocks: state.blocks }, at('2026-10-25T17:50'));
    expect(ur.text).toBe(
      'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. Aap ka session Cloud Data Engineering labs 10 minute mein hai, shaam 6 baje, 1 ghante ke liye. Us ke baad raat 9 baje Dinner with family hai. Aap tayyar hain?',
    );
    expect(ur.tts).toContain('دس منٹ میں ہے، شام چھ بجے، ایک گھنٹے کے لیے۔');
    // no half-translated leftovers
    expect(ur.text).not.toMatch(/[{}]|undefined/);
    expect(ur.tts).not.toMatch(/[{}]|undefined/);
  });

  it('says so when its time has already come, and when nothing comes after', () => {
    const line = opening(call({ about: 'block', block_id: 's_sun25' }), makeState(), at('2026-10-25T18:03'));
    expect(line.text).toBe('Hello Abdullah, this is DeepWork. It is time for your session Cloud Data Engineering labs, for 1 hour. After that there is nothing else today. Shall we start?');
  });

  it('tells a class or meeting until when it goes, with its note', () => {
    const state = makeState({ commitments: [commitment('c1', 'Training class', [1], '14:00', 180, { note: 'Bring the laptop' })] });
    const line = opening(call({ about: 'block', block_id: 'c_mon26' }), state, at('2026-10-26T13:50'));
    expect(line.text).toBe(
      'Hello Abdullah, this is DeepWork. Training class is in 10 minutes, at 2 PM, until 5 PM. Your note says: Bring the laptop. After that you have Finish AI Agent portfolio project at 8 PM. Anything to change?',
    );
  });

  it('reads out the day, in order, with times', () => {
    const line = opening(call({ kind: 'daily_call', about: 'day' }), makeState(), at('2026-10-26T08:00'));
    expect(line.text).toBe(
      'Hello Abdullah, this is DeepWork. You have 2 things today. At 2 PM, Training class, until 5 PM. At 8 PM, Finish AI Agent portfolio project, for an hour and a half. Would you like to change anything?',
    );
    const ur = opening(call({ kind: 'daily_call', about: 'day' }), urdu(), at('2026-10-26T08:00'));
    expect(ur.text).toBe(
      'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. Aaj aap ke 2 kaam hain. Dopahar 2 baje Training class, shaam 5 baje tak. Raat 8 baje Finish AI Agent portfolio project, dedh ghanta. Is mein kuch badalna hai?',
    );
    expect(ur.tts).toContain('آج آپ کے دو کام ہیں۔');
  });

  it('reads tomorrow once today is over, and at most six things', () => {
    const state = makeState();
    const night = opening(call({ about: 'day' }), state, at('2026-10-25T22:00'));
    expect(night.text).toContain('You have 2 things tomorrow. At 2 PM');
    state.blocks = Array.from({ length: 8 }, (_, i) => block(`b${i}`, 'commitment', `Thing ${i + 1}`, `2026-10-26T${String(9 + i).padStart(2, '0')}:00`, `2026-10-26T${String(9 + i).padStart(2, '0')}:30`));
    const full = opening(call({ about: 'day' }), state, at('2026-10-26T08:00'));
    expect(full.text).toContain('Thing 6');
    expect(full.text).not.toContain('Thing 7');
    expect(full.text).toContain('And 2 more.');
  });

  it('says when a day is free', () => {
    const line = opening(call({ about: 'day' }), makeState({ blocks: [] }), at('2026-10-26T08:00'));
    expect(line.text).toBe('Hello Abdullah, this is DeepWork. There is nothing on your plan for the rest of today. Shall we add something?');
  });

  it('tells the day it was asked for', () => {
    const now = at('2026-10-25T17:30');
    expect(opening(call({ about: 'day', date: '2026-10-26' }), makeState(), now).text).toContain('You have 2 things tomorrow.');
    // planned yesterday for a day that is here now, or for one that is over: what is left of today
    expect(opening(call({ about: 'day', date: '2026-10-25' }), makeState(), now).text).toContain('You have 1 thing today.');
    expect(opening(call({ about: 'day', date: '2026-10-24' }), makeState(), now).text).toContain('You have 1 thing today.');
  });

  it('gives your own reminder before its time, with how long is left', () => {
    const alarm = call({ kind: 'custom_call', about: 'note', title: 'Call Ammi', at: at('2026-10-25T18:30').getTime(), starts_at: at('2026-10-25T18:45').getTime() });
    expect(opening(alarm, makeState(), at('2026-10-25T18:30')).text).toBe(
      'Hello Abdullah, this is DeepWork. Your reminder is in 15 minutes, at 6:45 PM: Call Ammi. Shall I remind you again later?',
    );
    expect(both(opening(alarm, urdu(), at('2026-10-25T18:30')))).toEqual([
      'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. 15 minute mein, shaam paune 7 baje, aap ka reminder hai: Call Ammi. Baad mein dobara yaad dilana hai?',
      'السلام علیکم Abdullah، یہ ڈیپ ورک کی کال ہے۔ پندرہ منٹ میں، شام پونے سات بجے، آپ کا ریمائنڈر ہے: Call Ammi۔ بعد میں دوبارہ یاد دلانا ہے؟',
    ]);
    // the second ring, at the time itself
    expect(opening(alarm, makeState(), at('2026-10-25T18:45')).text).toContain('You asked me to remind you at 6:45 PM: Call Ammi.');
  });

  it('gives your own reminder in your words', () => {
    const alarm = call({ kind: 'custom_call', about: 'note', title: 'Call Ammi', at: at('2026-10-25T18:45').getTime() });
    expect(opening(alarm, makeState(), at('2026-10-25T18:45')).text).toBe(
      'Hello Abdullah, this is DeepWork. You asked me to remind you at 6:45 PM: Call Ammi. Shall I remind you again later?',
    );
    expect(opening(alarm, urdu(), at('2026-10-25T18:45')).text).toBe(
      'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. Aap ne shaam paune 7 baje yaad dilane ko kaha tha: Call Ammi. Baad mein dobara yaad dilana hai?',
    );
  });

  it('keeps titles to itself when you asked for that', () => {
    const state = makeState();
    state.profile.hide_titles = true;
    const line = opening(call({ about: 'block', block_id: 's_sun25' }), state, at('2026-10-25T17:50'));
    expect(line.text).toContain('Your focus session starts in 10 minutes');
    expect(line.text).not.toContain('Cloud');
  });

  it('still says something useful when the plan is not there', () => {
    const line = opening(call({ about: 'block', block_id: 'gone', title: 'Gym' }), makeState(), at('2026-10-25T17:50'));
    expect(line.text).toBe('Hello Abdullah, this is DeepWork. Gym. Anything to change?');
    expect(opening(call({ about: 'block', block_id: 'gone', title: 'Gym' }), null, new Date()).text).toBe('Hello, this is DeepWork. Gym. Anything to change?');
  });

  it('confirms a button with the new time', () => {
    expect(closing('snooze', 'ur-Latn', '20:10').text).toBe('Theek hai, ab yeh raat 8 baj kar 10 minute par hai.');
    expect(closing('snooze', 'en', '20:10').text).toBe('Okay, it is now at 8:10 PM.');
    expect(closing('start', 'en').text).toBe("Great, let's start.");
  });
});
