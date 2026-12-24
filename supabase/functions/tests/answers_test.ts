import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { QUESTIONS, usualAnswer } from '../_shared/assistant/answers.ts';
import type { CallLine, CallSubject } from '../_shared/assistant/call.ts';
import type { AppState, Block } from '../_shared/state.ts';
import { makeState, NOW, S_SUN25 } from './fixtures.ts';

// NOW is Sunday 25 October 2026, 17:15 in Karachi; the session "Cloud Data Engineering labs" is
// at 18:00. The provider allows a hundred requests a day for everybody together, so what people
// say on nearly every call must not need one.

type Kind = 'session' | 'class' | 'day' | 'note' | 'test';
/** What came of it: the action, its minutes or day, and whether the call goes on. */
type Result = string | null;

const OPENING: Record<Kind, { en: string; ur: string }> = {
  session: {
    en: 'Hello Abdullah, this is DeepWork. Your session Cloud Data Engineering labs starts in 45 minutes, at 6 PM, for 1 hour. After that there is nothing else today. Are you ready?',
    ur: 'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. Aap ka session Cloud Data Engineering labs 45 minute mein hai, shaam 6 baje, 1 ghante ke liye. Us ke baad aaj aur kuch nahi hai. Aap tayyar hain?',
  },
  class: {
    en: 'Hello Abdullah, this is DeepWork. Training class is in 45 minutes, at 6 PM, until 7 PM. After that there is nothing else today. Anything to change?',
    ur: 'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. Training class 45 minute mein hai, shaam 6 baje, raat 7 baje tak. Us ke baad aaj aur kuch nahi hai. Kuch badalna hai?',
  },
  day: {
    en: 'Hello Abdullah, this is DeepWork. You have 1 thing today. At 6 PM, Cloud Data Engineering labs, for 1 hour. Would you like to change anything?',
    ur: 'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. Aaj aap ka 1 kaam hai. Shaam 6 baje Cloud Data Engineering labs, 1 ghanta. Is mein kuch badalna hai?',
  },
  test: {
    en: 'Hello Abdullah, this is DeepWork. This is a test call, and it is coming through fine. Now say something, for example: what is on my plan today?',
    ur: 'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. Yeh test call hai, aur aap tak theek pahunch rahi hai. Ab kuch bol kar dekhein, jaise: mera aaj ka plan kya hai?',
  },
  note: {
    en: 'Hello Abdullah, this is DeepWork. Your reminder is in 15 minutes, at 5:30 PM: Take the medicine. Shall I remind you again later?',
    ur: 'Assalam-o-alaikum Abdullah, yeh DeepWork ki call hai. 15 minute mein, shaam saade 5 baje, aap ka reminder hai: Dawa khana. Baad mein dobara yaad dilana hai?',
  },
};

interface Call {
  kind?: Kind;
  urdu?: boolean;
  now?: Date;
  /** What was said after the opening. */
  then?: CallLine[];
  block?: Partial<Block>;
  /** Another first line. */
  opening?: string;
}

function answer(said: string, { kind = 'session', urdu = false, now = NOW, then = [], block: over = {}, opening }: Call = {}) {
  const state: AppState = makeState();
  state.profile = { ...state.profile, language: urdu ? 'ur-Latn' : 'en' };
  const found = state.blocks.find((b) => b.id === S_SUN25)!;
  const block: Block = { ...found, ...(kind === 'class' ? { kind: 'commitment', goal_id: null, title: 'Training class' } : {}), ...over };
  const subject: CallSubject = kind === 'session' || kind === 'class'
    ? { about: 'block', block, note: null }
    : kind === 'day' || kind === 'test'
    ? { about: kind, block: null, note: null }
    : { about: 'note', block: null, note: urdu ? 'Dawa khana' : 'Take the medicine', at: '2026-10-25T12:30:00Z' };
  const history: CallLine[] = [{ who: 'agent', text: opening ?? OPENING[kind][urdu ? 'ur' : 'en'] }, ...then];
  return usualAnswer(said, { state, now, subject, history });
}

const result = (said: string, call: Call = {}): Result => {
  const r = answer(said, call);
  if (!r) return null;
  const { type, minutes, date, time } = r.action;
  return [type, minutes, date?.slice(5), time, r.end_call ? 'ends' : 'goes on'].filter((x) => x !== null && x !== undefined).join(' ');
};

const all = (call: Call, table: Record<string, string[]>) => {
  const wrong = Object.entries(table).flatMap(([expected, phrases]) =>
    phrases.map((said) => [said, result(said, call) ?? 'model', expected]).filter(([, got]) => got !== expected).map(([said, got]) => `"${said}": ${got}, not ${expected}`)
  );
  assertEquals(wrong, []);
};

Deno.test('a session: start, later, not today and done are understood by themselves, in English', () => {
  all({}, {
    'start ends': ['Start', 'Start now', "Let's start.", 'Yes, start it', "Okay, let's go", 'Start the session please', 'Yes, start', "Sure, let's begin", "I'll start right now", 'You can start it now'],
    'snooze 10 ends': ['Ten minutes later', '10 minutes later, please', 'Make it 10 minutes later', '10 more minutes', 'Give me ten more minutes', 'No, ten minutes later', '10 minutes', 'Snooze for 10 minutes', 'Not now, 10 minutes later',
      'Give me ten minutes', 'Wait 10 minutes', 'Another ten minutes', 'Can I have ten more minutes?', 'After 10 minutes'],
    'snooze 20 ends': ['20 minutes later', 'Can you make it twenty minutes later?'],
    'snooze 30 ends': ['Half an hour later'],
    'snooze 45 ends': ['Forty-five minutes later'],
    'snooze 60 ends': ['An hour later', 'one hour later'],
    'skip ends': ['Not today', 'No, not today', 'Skip it', 'Please skip it today', 'Leave it for today', "I can't today", 'Leave it', 'Forget it', 'Cancel it', 'Cancel the session', "I can't make it today"],
    'done ends': ['I already did it', "I've finished it", 'Already done', "It's already done"],
    'plan 10-25 goes on': ['What is on my plan today?', "What's my schedule for today", 'Tell me my schedule', 'What do I have to do today?', 'Read my plan'],
    'plan 10-26 goes on': ['What do I have tomorrow?', "Tell me tomorrow's schedule", 'And what is on my plan for tomorrow?', "Tomorrow's schedule"],
    // when, or not at all?
    'none goes on': ['Later', 'Start later', "Let's start later", "I'll do it later", 'Maybe later', 'A little later'],
  });
  // a moment, and then the answer
  all({}, { 'none goes on': ['Wait', 'Wait a minute', 'One minute', 'Hold on', 'Just a moment', 'Give me a second'] });
  assertEquals(answer('Wait')!.reply, 'Okay, take your time.');
  const then: CallLine[] = [{ who: 'user', text: 'Wait' }, { who: 'agent', text: 'Okay, take your time.' }];
  all({ then }, { 'none ends': ['Yes'], 'start ends': ['Start'], 'none goes on': ['No'] });
});

Deno.test('a session: the same in Roman Urdu', () => {
  all({ urdu: true }, {
    'start ends': ['Shuru karo', 'Haan, shuru karte hain', 'Theek hai shuru karo', 'Ji shuru kar do', 'start karo', 'Haan start kar dein', 'chalo shuru karein', 'Abhi shuru karo', 'Start'],
    'snooze 10 ends': ['Das minute baad', '10 minute baad', 'Nahi, das minute baad', 'Abhi nahi, das minute baad', '10 minute ke baad shuru karte hain', 'das minute baad kar do', 'das minute aur', '10 minute'],
    'snooze 20 ends': ['Bees minute baad'],
    'snooze 30 ends': ['Aadhe ghante baad', 'aadha ghanta baad kar do'],
    'snooze 60 ends': ['Ek ghante baad'],
    'skip ends': ['Aaj nahi', 'Nahi, aaj nahi', 'Aaj rehne do', 'Skip kar do', 'aaj nahi ho sakta', 'Aaj ke liye chhor do', 'Rehne do', 'Chhor do', 'Cancel kar do', 'aaj cancel kar dein'],
    'done ends': ['Ho gaya', 'Kar liya hai', 'Main ne kar liya hai', 'Pehle hi ho gaya hai', 'Ji ho gaya'],
    'plan 10-25 goes on': ['Aaj ka plan kya hai', 'mera schedule batao', 'Mera aaj ka schedule kya hai?', 'Aaj kya kya karna hai', 'plan sunao'],
    'plan 10-26 goes on': ['Kal ka schedule bata do', 'kal kya hai', 'Mujhe kal ka plan batayein', 'Kal ka plan?'],
    'none goes on': ['Baad mein', 'Baad mein shuru karenge', 'Thori der baad', 'Abhi nahi, baad mein', 'Ruko', 'Ek minute', 'Ek minute ruko', 'Zara ruko'],
  });
});

Deno.test('a session: the same in Urdu script, which is how a call writes down Urdu', () => {
  all({ urdu: true }, {
    'start ends': ['شروع کرو', 'ہاں، شروع کرتے ہیں۔', 'جی شروع کر دو', 'سٹارٹ کر دو', 'اسٹارٹ کرو', 'ٹھیک ہے شروع کریں', 'ابھی شروع کرو'],
    'snooze 10 ends': ['دس منٹ بعد', '10 منٹ بعد', '۱۰ منٹ بعد۔', 'نہیں، دس منٹ بعد', 'ابھی نہیں، دس منٹ بعد', 'دس منٹ کے بعد شروع کرتے ہیں', 'دس منٹ اور', 'مجھے دس منٹ دو', 'مجھے دس منٹ اور دے دو', 'دس منٹ رکو'],
    'snooze 20 ends': ['بیس منٹ بعد کر دو'],
    'snooze 30 ends': ['آدھے گھنٹے بعد'],
    'snooze 60 ends': ['ایک گھنٹے بعد'],
    'skip ends': ['آج نہیں', 'نہیں، آج نہیں', 'آج رہنے دو', 'سکپ کر دو', 'آج نہیں ہو سکے گا', 'آج میں نہیں کر سکتا', 'رہنے دو', 'چھوڑ دو', 'کینسل کر دیں'],
    'done ends': ['ہو گیا', 'میں نے کر لیا ہے', 'کر لیا'],
    'plan 10-25 goes on': ['میرا آج کا پلان کیا ہے؟', 'آج کا شیڈول بتاؤ', 'میرا شیڈول بتا دو', 'میرے آج کے کام کیا ہیں؟', 'آج مجھے کیا کرنا ہے؟'],
    'plan 10-26 goes on': ['کل کا شیڈول بتا دو', 'کل کیا ہے', 'کل کا پلان؟'],
    'none goes on': ['بعد میں', 'بعد میں شروع کریں گے', 'تھوڑی دیر بعد', 'ایک منٹ', 'ایک منٹ رکو'],
  });
});

Deno.test('asked politely, or said in a whole sentence, it is the same answer', () => {
  all({}, {
    'snooze 10 ends': ['Can we do it ten minutes later?', 'Can we do it 10 minutes later?', 'Could we make it 10 minutes later?', 'Can I start ten minutes later?', 'Can we do this ten minutes later?',
      'Shall we do it ten minutes later?', 'Can you give me ten minutes?', 'I will do it after 10 minutes', 'Start it after ten minutes', 'Can we start after 10 minutes?', "I'll start after ten minutes",
      "I'll do it ten minutes later", 'I want to start 10 minutes later', 'Push it by 10 minutes', 'Push it back 10 minutes', 'Can we push it back by ten minutes?', 'Delay it by 10 minutes',
      'Can you delay it by ten minutes?', 'Postpone it by 10 minutes', "Sorry, I'm busy, 10 minutes later"],
    'none goes on': ['Can we do it later?', 'Can I start a bit later?', 'I want to do it later', "Maybe I'll do it later", 'Shall we do it later?', "I'm busy", "I'm busy now", 'I am busy right now', "Sorry, I'm busy right now", "I don't have time now", 'I have no time'],
    'skip ends': ['Can we skip it today?', 'Can I skip it?', 'Can we leave it for today?', "I'll skip it today", "I don't want to do it today", "I don't have time today", 'I have no time today', 'Sorry, not today'],
    'none ends': ["Yes, let's do it", "Okay, let's do it", "I'll start on time", 'Yes, I will do it'],
    model: ['Can we do it tomorrow?', 'Can we do it at 8?', 'Can we do it ten minutes earlier?', 'Can we make it ten minutes?', 'Can we do it for ten minutes?', 'Can we do it?', 'Can we do it in ten minutes?', 'Move it by 10 minutes',
      'Shall we start?', 'Shall we leave it for today?', 'Shall we skip it?', "I can't do it later", "I won't skip it", 'I will not skip it today', "I don't want to skip it today", 'Should we do it ten minutes later?', 'Why ten minutes later?',
      "I'm busy tomorrow", "I'm busy until 8", 'Am I busy?', 'I have time today', "I'm not busy", 'Sorry?', 'I start in ten minutes?', 'It starts in ten minutes', 'It is ten minutes late', 'Do I have time?', "Don't push it by ten minutes",
      'I will be late', "I'll do it tomorrow", "I'll do the dishes", "I don't want to", "I don't want to do it", 'Can you tell me why?', 'I will call you later', 'Can he do it ten minutes later?'],
  });
  all({ urdu: true }, {
    'snooze 10 ends': ['Main das minute baad karunga', 'Main 10 minute baad shuru karunga', 'میں دس منٹ بعد کروں گا', 'میں دس منٹ بعد شروع کروں گا', 'Hum das minute baad karenge', 'Das minute baad kar lete hain', 'دس منٹ بعد کر لیتے ہیں',
      'Kya hum das minute baad kar sakte hain?', 'کیا ہم دس منٹ بعد کر سکتے ہیں؟', 'دس منٹ بعد کر سکتے ہیں؟', 'کیا دس منٹ بعد ہو سکتا ہے؟', 'Das minute baad kar lein?', 'دس منٹ بعد کر لیں؟', 'Das minute baad kar dena', 'دس منٹ بعد کر دینا',
      'Das minute ruk jao', 'دس منٹ رک جاؤ', 'دس منٹ رک جائیں', 'دس منٹ آگے کر دو', '10 minute aage kar do', 'Das minute late kar do', 'دس منٹ لیٹ کر دو', 'Main das minute baad start karta hoon',
      // "baad", as it comes over a phone line
      'دس منٹ بات کروں گا', 'das minute baat karunga'],
    'none goes on': ['Main baad mein karunga', 'میں بعد میں کروں گا', 'Main thori der mein karta hoon', 'میں تھوڑی دیر میں کرتا ہوں', 'Baad mein kar leta hoon', 'بعد میں کر لیں گے', 'Kya baad mein kar sakte hain?', 'کیا ہم بعد میں کر سکتے ہیں؟',
      'Main busy hoon', 'Abhi busy hoon', 'میں ابھی مصروف ہوں', 'Abhi masroof hoon', 'Abhi time nahi hai', 'ابھی وقت نہیں ہے', 'Mera mood nahi hai', 'Time nahi hai abhi mere paas', 'ایک منٹ رک جاؤ', 'Ruk jao'],
    'skip ends': ['Aaj mood nahi hai', 'آج موڈ نہیں ہے', 'Aaj mera mood nahi hai', 'Aaj time nahi hai', 'آج ٹائم نہیں ہے', 'آج میرے پاس وقت نہیں ہے', 'Aaj time nahi hai mere paas', 'Time nahi hai aaj', 'Aaj rehne dete hain', 'آج رہنے دیتے ہیں', 'Kya aaj skip kar sakte hain?', 'Skip kar dete hain'],
    'done ends': ['Main kar chuka hoon', 'میں کر چکا ہوں', 'Hum kar chuke hain'],
    model: ['Kya das minute baad shuru hai?', 'کیا دس منٹ بعد شروع ہے؟', 'Das minute baad?', 'دس منٹ بعد؟', 'Aaj rehne dein?', 'آج رہنے دیں؟', 'Kya aaj rehne dein?', 'Main das minute mein karunga', 'Main das minute baat nahi karunga', 'Das minute pehle kar lete hain',
      'Kal das minute baad karunga', 'Main kal karunga', 'Main kal busy hoon', 'Main aath baje karunga', 'Main baad mein call karunga', 'Kya main busy hoon?', 'Time kya hai?', 'Aaj time hai', 'Mood hai', 'Main das minute baad gym jaunga', 'Ek baat karni hai', 'ایک بات کرنی ہے',
      'Das minute baat karni hai', 'Main ruk jaunga', 'aage kar do', 'Kal mood nahi hai', 'Das minute baad nahi kar sakta', 'Baad mein nahi', 'Baad mein nahi karunga', 'Das minute late hoon', 'Aage kya hai?'],
  });
  // it has begun, or is about to: "in ten minutes" can mean nothing else
  const due = { now: new Date('2026-10-25T13:01:00Z'), opening: 'Hello, this is DeepWork. It is time for your session labs, for 1 hour. Shall we start?' };
  all(due, {
    'snooze 10 ends': ['Can we do it in ten minutes?', 'Can we start in ten minutes?', "I'll start in ten minutes", "I'll do it in 10 minutes", "I'll be ready in ten minutes", 'Shall we do it in 10 minutes?', 'Start it in ten minutes'],
    'start ends': ["Yes, let's do it", "Okay, let's do it"],
    model: ['Shall we start?', 'It is in ten minutes', 'Will it start in ten minutes?'],
  });
  all({ ...due, urdu: true, opening: 'Aap ka session labs shuru karne ka waqt ho gaya hai. Shuru karein?' }, {
    'snooze 10 ends': ['Main das minute mein shuru karta hoon', 'میں دس منٹ میں شروع کرتا ہوں', 'Das minute mein karta hoon', 'Main das minute mein karunga'],
    model: ['Shuru karein?', 'شروع کریں؟'],
  });
  // a class doesn't move because you are late or busy
  all({ kind: 'class' }, {
    'skip ends': ["I'm not going today", 'I am not coming today', "I don't have time today"],
    'none ends': ["I'm here", "I'm already there", 'I have arrived'],
    model: ["I'm busy", 'Can we do it ten minutes later?', 'I will be ten minutes late', "I'm not going tomorrow", 'Where am I going today?'],
  });
  all({ kind: 'class', urdu: true }, {
    'none ends': ['Theek hai main jata hoon', 'ٹھیک ہے میں جاتا ہوں', 'Main pohanch gaya hoon', 'میں پہنچ گیا ہوں'],
    'skip ends': ['Aaj time nahi hai'],
    model: ['Main busy hoon', 'Main nahi jata', 'Main das minute baad jaunga', 'Kya main jata hoon?'],
  });
  all({ kind: 'note' }, {
    'done ends': ["I'll take it now", "I'll do it now", "I'm taking it now", "I'm doing it right now"],
    'none ends': ['No need', 'Not needed', 'Okay, I will do it'],
    'snooze 10 ends': ['Call me back in ten minutes', 'Can you remind me again in ten minutes?', 'Could you call me back in 10 minutes?'],
    'move 10-25 17:30 ends': ['Can you remind me later?', 'Could you call me back later?', 'Call me back', "I'm busy right now"],
    model: ["I'll take it tomorrow", "I'll take it at 7", "I won't take it", 'Can you remind me tomorrow?', 'Do I need it?', 'What do I need?', 'I need it', 'Shall I take it now?', 'Should I do it now?'],
  });
  all({ kind: 'note', urdu: true }, {
    'snooze 10 ends': ['دس منٹ بعد دوبارہ یاد دلا سکتے ہیں؟', 'کیا دس منٹ بعد دوبارہ کال کر سکتے ہیں؟', 'دس منٹ بعد پھر بتانا', 'Das minute baad yaad dila dena', 'Main das minute baad karunga', 'میں دس منٹ بعد کھاؤں گا', 'دس منٹ بات یاد دلانا'],
    'none ends': ['Zaroorat nahi', 'ضرورت نہیں ہے', 'Ab zaroorat nahi hai'],
    'move 10-25 17:30 ends': ['Main baad mein karunga', 'میں بعد میں کروں گا', 'Abhi busy hoon', 'Baad mein kha loon ga'],
    model: ['Kya das minute baad hai?', 'Das minute baad kya hai?', 'Zaroorat hai', 'Main nahi karunga', 'Kal baad mein karunga'],
  });
  all({ kind: 'day' }, { 'none ends': ['Looks good', 'Sounds good', 'That sounds great, thanks', 'No changes', 'No need'], model: ["I'm busy", 'It looks bad', 'Can we do it later?', "I don't have time today"] });
  all({ kind: 'day', urdu: true }, { 'none ends': ['بس اتنا ہی کافی ہے', 'کافی ہے', 'Kafi hai', 'Zaroorat nahi'], model: ['Kafi kaam hai', 'Aaj time nahi hai'] });
  // it moves by what was heard, and the screen shows the word that was meant
  assertEquals(answer('دس منٹ بات کروں گا', { urdu: true })!.heard, '10 minute baad karoon ga');
  assertEquals(answer("I'm busy now")!.reply, 'Okay. How many minutes later? Or shall we leave it for today?');
});

Deno.test('anything that says more, or something else, is for the model', () => {
  const model = [
    'Move it to 8', 'Start at 8', 'Start in the evening', 'Tomorrow at 6', 'Call me in 10 minutes', 'Remind me again in 10 minutes', 'Make it 10 minutes long',
    'Start 10 minutes earlier', '10 minutes before', 'For 10 minutes', 'Start for 10 minutes', 'Make it 10 minutes', "Don't start", 'Do not skip it', 'Start and add gym at 7',
    '2 minutes later', '5 hours later', 'What time is it?', 'Yes, tomorrow', 'Not today, tomorrow at 8', 'Skip the class tomorrow', 'What?', 'you', 'Hmm', 'Why', '', '...',
    'Thank you', 'What did you say', 'Add gym', 'What do I have on Friday?', 'What did I do today?', '10 minutes later and call me', '10 or 20 minutes later',
    // in Pakistan "done" is also "agreed": a session is not over because of it
    'Done',
    // 45 minutes before: from now, or later than planned?
    'In 20 minutes', 'Start in 10 minutes',
    "I'm not going to start", "I can't start now", 'Should I start?', 'Did it start?', 'Start tomorrow', 'Start a new session', 'Call me later', 'Change my plan',
    'I have a plan', 'Schedule', 'What is today?', "I don't know", "Don't leave it", "Don't cancel it", 'Cancel everything', 'Leave me alone',
    'Schedule it for tomorrow', 'Schedule me for tomorrow', 'Schedule this for tomorrow', 'Plan it for tomorrow',
    // asked, not said
    '45 minutes?', 'Start?', 'Not today?', 'Skip it?',
  ];
  const urdu = [
    '8 baje kar do', 'Kal 6 baje', 'Das minute pehle', 'das minute baad call karna', '10 minute ka session kar do', 'shuru mat karo', 'shuru nahi karna', 'Aaj nahi, kal', 'kal nahi',
    'kya', 'kyun', 'plan badal do', 'kya shuru karoon', 'mat chhoro', 'rehne mat do', 'kal ke liye schedule karo', 'shuru kab karna hai', 'aaj aur kal ka plan batao', 'nahi kiya', 'kar loon ga', 'kal kya tha', 'gym add kar do', 'Jumma ka plan batao', 'shaam ko', 'das minute mein',
    'آٹھ بجے کر دو', 'کل چھ بجے', 'شروع مت کرو', 'دس منٹ پہلے', 'جم شامل کر دو', 'دس منٹ بعد کال کرنا', 'کل نہیں',
  ];
  all({}, { model });
  all({ urdu: true }, { model: urdu });
});

Deno.test('yes, no and okay answer the question the phone asked', () => {
  const yes = ['Yes', 'Yes, I am ready', "I'm ready", 'Yeah sure', 'Okay', 'Yes please', 'Of course', 'Absolutely', 'Go ahead'];
  const haan = ['Haan', 'Ji haan', 'Haan main tayyar hoon', 'Ji', 'Theek hai', 'Ji inshallah', 'جی', 'ہاں', 'جی ہاں، میں تیار ہوں', 'ٹھیک ہے', 'جی انشاءاللہ', 'جی ان شاء اللہ'];
  // three quarters of an hour before: it will begin when it is time
  all({}, { 'none ends': yes });
  all({ urdu: true }, { 'none ends': haan });
  assertEquals(answer('Yes')!.reply, 'Great. You will get a notification at 6 PM. Bye.');
  assertEquals(answer('haan', { urdu: true })!.reply, 'Bohat khoob. Shaam 6 baje notification aa jayegi. Allah Hafiz.');
  // about to begin, or already due: it begins
  const soon = new Date('2026-10-25T12:57:00Z');
  all({ now: soon }, { 'start ends': yes });
  const due = { now: new Date('2026-10-25T13:01:00Z'), opening: 'Hello, this is DeepWork. It is time for your session labs, for 1 hour. Shall we start?' };
  all(due, { 'start ends': [...yes, 'Okay then', 'Alright'], 'snooze 10 ends': ['In 10 minutes'] });
  all({ ...due, urdu: true, opening: 'Aap ka session labs shuru karne ka waqt ho gaya hai. Shuru karein?' }, { 'start ends': haan, 'snooze 10 ends': ['das minute mein'] });

  const no = ['No', 'Not now', 'Not yet', "No, I'm not ready", 'No, not yet'];
  const nahi = ['Nahi', 'Abhi nahi', 'Ji nahi', 'Abhi tayyar nahi hoon', 'نہیں', 'ابھی نہیں'];
  for (const call of [{}, due]) all(call, { 'none goes on': no });
  all({ urdu: true }, { 'none goes on': nahi });
  assertEquals(answer('No')!.reply, 'Okay. How many minutes later? Or shall we leave it for today?');
  // and the answer to that needs no model either
  const then = (text: string): CallLine[] => [{ who: 'user', text: 'no' }, { who: 'agent', text }];
  all({ then: then(answer('No')!.reply) }, { 'snooze 15 ends': ['15', 'Fifteen minutes', 'fifteen'], 'skip ends': ['Leave it', 'Leave it for today', 'Not today'], model: ['Yes', 'Tomorrow'] });
  all({ urdu: true, then: then(answer('Nahi', { urdu: true })!.reply) }, { 'snooze 15 ends': ['15', 'Pandrah minute', 'پندرہ'], 'skip ends': ['Rehne do', 'Aaj rehne do', 'رہنے دو'], model: ['haan'] });
});

Deno.test('a class or an appointment: nothing to change is the end, "yes" asks what', () => {
  all({ kind: 'class' }, {
    'none ends': ['No', 'Okay', 'No, thank you', 'Nothing', "No, that's fine", 'Okay, bye', 'Good', 'Leave it as it is', 'Leave it', "I'm good", 'Got it', 'Okay, got it, thanks', 'Cool',
      "I'm on my way", "I'm going now", "Yes, I'm going", "Okay, I'll be there"],
    'none goes on': ['Yes'],
    'skip ends': ['Not today', 'Skip it', 'Cancel it', "I can't go", "I can't go today", "No, I can't make it"],
    // a class doesn't start or move because you are late
    model: ['Start', '10 minutes later', 'Make it 3 pm', 'Done', "I'm not going", "I can't go tomorrow", 'Am I going?'],
    // "nahi, ja raha hoon" and "nahi ja raha hoon" are the same words
  });
  all({ kind: 'class', urdu: true }, {
    'none ends': ['Nahi', 'Theek hai', 'Kuch nahi', 'Nahi, shukriya', 'Nahi bas', 'ٹھیک ہے', 'نہیں، کچھ نہیں', 'Theek hai, Allah Hafiz', 'Rehne do', 'Main ja raha hoon', 'Haan, nikal rahi hoon', 'جا رہا ہوں'],
    'none goes on': ['Haan', 'جی ہاں'],
    'skip ends': ['Aaj nahi', 'Aaj nahi jana', 'آج نہیں جا سکتا', 'Aaj nahi jaunga', 'Nahi ja sakta', 'کینسل کر دو'],
    model: ['Shuru karo', '3 baje kar do', 'Shukriya', 'Nahi ja raha hoon', 'kal nahi ja sakta'],
  });
});

Deno.test('the plan of the day: it ends with "no", and goes on with "yes" and with another day', () => {
  all({ kind: 'day' }, {
    'none ends': ['No', 'No thanks', "No, that's all, thank you", "That's all", 'Nothing else', 'Okay', 'Okay, thank you', 'Bye', 'Goodbye', 'Perfect, thanks', 'Leave it', "I'm good, thanks", 'Not now'],
    'none goes on': ['Yes', 'Yes please'],
    'plan 10-26 goes on': ['And tomorrow?', 'What about tomorrow?', 'What do I have tomorrow'],
    model: ['Move the gym to 7', 'Call me at 5', 'Start', 'Thank you', '10 minutes later', 'Cancel it', 'Skip it', "I'm going"],
  });
  all({ kind: 'day', urdu: true }, {
    'none ends': ['Nahi', 'Nahi shukriya', 'Kuch nahi', 'Aur kuch nahi, bas', 'Bas theek hai', 'Theek hai shukriya', 'Allah hafiz', 'Khuda Hafiz', 'نہیں بس', 'شکریہ، اللہ حافظ', 'نہیں، بس یہی، شکریہ'],
    'none goes on': ['Haan ji'],
    'plan 10-26 goes on': ['Aur kal?', 'Kal ka batao', 'کل کا بتاؤ', 'aur kal ka schedule?'],
    model: ['gym 7 baje kar do', '5 baje call karna', 'das minute baad'],
  });
  // an empty day: "shall we add something?"
  const empty = { opening: 'Hello, this is DeepWork. There is nothing on your plan for the rest of today. Shall we add something?' };
  all({ kind: 'day', ...empty }, { 'none goes on': ['Yes', 'Okay'], 'none ends': ['No'] });
  assertEquals(answer('Yes', { kind: 'day', ...empty })!.reply, 'What shall I add, and when?');
  // thanks after something was said is the end; as the very first word it may have been noise
  all({ kind: 'day', then: [{ who: 'user', text: 'move it to 7' }, { who: 'agent', text: 'Okay, the gym is at 7 now. Anything else?' }] }, {
    'none ends': ['Thank you', 'No', 'No, that is all', 'Okay'],
    'none goes on': ['Yes'],
  });
  all({ kind: 'day', urdu: true, then: [{ who: 'user', text: 'gym 7 baje' }, { who: 'agent', text: 'Theek hai, gym ab 7 baje hai. Aur kuch?' }] }, {
    'none ends': ['Shukriya', 'Nahi', 'Bas'],
    'none goes on': ['Haan'],
  });
});

Deno.test('a reminder of their own: done, again in a while, and no', () => {
  all({ kind: 'note' }, {
    'done ends': ['Done', 'I took it', 'I have taken it', 'Yes, I took my medicine', 'Already done', "I've already taken the medicine"],
    'snooze 10 ends': ['10 minutes later', 'In ten minutes', 'Again in 10 minutes', 'Call me again in 10 minutes', 'Remind me again in 10 minutes', 'Yes, in 10 minutes'],
    'snooze 15 ends': ['Good. Remind me about the medicine again in 15 minutes'],
    'skip ends': ['Not today', 'Skip it', 'Cancel it'],
    // "no" is no more calls; the notification at its own time still comes
    'none ends': ['Okay', 'Okay, thank you', 'Alright, bye', 'No', 'No thanks', "No, that's all", 'Leave it', "I'm good", 'Got it', "Don't call me again", "No, don't remind me again"],
    // at its time once more, and then as a call
    'move 10-25 17:30 ends': ['Yes', 'Yes please', 'Remind me again', 'Yes, call me again later', 'Later', 'Not yet', 'Not now', 'Not now, later'],
    model: ['Remind me tomorrow', 'Call me again tomorrow', 'At 7', 'Move it to tomorrow', 'Take the medicine', 'Is it the medicine?', 'Thank you'],
  });
  all({ kind: 'note', urdu: true }, {
    'done ends': ['Ho gaya', 'Main ne kha li', 'Haan, main ne dawa kha li hai', 'Dawa le li hai', 'میں نے دوا کھا لی ہے', 'ہو گیا', 'ابھی کھا لیتا ہوں', 'ابھی کھاتا ہوں'],
    'snooze 10 ends': ['Das minute baad', 'Das minute baad phir call karna', 'Abhi nahi, das minute baad dobara call karna', '10 minute baad yaad dilana', 'دس منٹ بعد دوبارہ کال کرنا', 'دس منٹ میں'],
    'skip ends': ['Aaj nahi', 'آج نہیں', 'cancel kar do'],
    'none ends': ['Theek hai', 'Theek hai shukriya', 'ٹھیک ہے', 'اچھا ٹھیک ہے', 'Nahi', 'Nahi, shukriya', 'Nahi bas', 'نہیں', 'Rehne do', 'Ab call mat karna', 'دوبارہ کال مت کرنا'],
    'move 10-25 17:30 ends': ['Haan', 'جی ہاں', 'Baad mein', 'Haan, baad mein yaad dilana', 'Dobara call karna', 'یاد دلا دینا', 'پھر سے یاد دلا دینا', 'Abhi nahi', 'ابھی نہیں'],
    model: ['7 baje', 'kal yaad dilana', 'dawa kahan hai', 'نہیں کھائی', 'پانچ بجے یاد دلانا', 'kal dobara yaad dilana'],
  });
  assertEquals(answer('No', { kind: 'note' })!.reply, 'Okay, no more calls. You will get a notification at 5:30 PM. Bye.');
  assertEquals(answer('Nahi', { kind: 'note', urdu: true })!.reply, 'Theek hai, ab call nahi aayegi. Shaam saade 5 baje notification aa jayegi. Allah Hafiz.');
  assertEquals(answer('Okay', { kind: 'note' })!.reply, 'Okay. You will get a notification at 5:30 PM. Bye.');
  assertEquals(answer('Yes', { kind: 'note' })!.reply, 'Okay, I will call you again at 5:30 PM. Bye.');
  // its time has come: "yes" needs to know when
  const late = { kind: 'note' as const, now: new Date('2026-10-25T12:31:00Z') };
  all(late, { 'none goes on': ['Yes'], 'none ends': ['Okay'], 'skip ends': ['No'], 'done ends': ['Done'] });
  assertEquals(answer('Okay', late)!.reply, 'Okay. Bye.');
  const then: CallLine[] = [{ who: 'user', text: 'yes' }, { who: 'agent', text: answer('Yes', late)!.reply }];
  all({ ...late, then }, { 'snooze 20 ends': ['20', 'Twenty minutes', 'In twenty minutes'] });
});

Deno.test('what cannot be done to it goes to the model', () => {
  for (const status of ['in_progress', 'done', 'skipped'] as const) {
    all({ block: { status } }, { model: ['Start', '10 minutes later', 'Not today', 'I already did it', 'Yes'], 'plan 10-25 goes on': ['What is my plan today?'] });
  }
});

Deno.test('"Hello? Can you hear me?" and "say that again" leave the question open', () => {
  const hello: CallLine[] = [{ who: 'agent', text: 'Hello? Can you hear me?' }];
  all({ then: hello }, { 'none goes on': ['Yes', 'Okay'], 'start ends': ['Start'] });
  assertEquals(answer('Yes', { then: hello })!.reply, 'Good. Are you ready?');
  const salam: CallLine[] = [{ who: 'agent', text: 'Hello? Aap sun rahe hain?' }];
  assertEquals(answer('Ji haan', { urdu: true, then: salam })!.reply, 'Ji. Aap tayyar hain?');
  assertEquals(answer('جی', { urdu: true, then: salam })!.reply_voice, 'جی۔ آپ تیار ہیں؟');
  const again: CallLine[] = [{ who: 'agent', text: "Sorry, I didn't get that. Could you say it again?" }];
  all({ then: again }, { 'none ends': ['Yes'], 'none goes on': ['No'] });
});

Deno.test('a greeting first: the question once more', () => {
  all({}, { 'none goes on': ['Hello', 'Hello?', 'Hi', 'Hello, yes'], 'start ends': ['Hello, start it'] });
  all({ urdu: true }, { 'none goes on': ['Walaikum assalam', 'Assalam-o-alaikum', 'وعلیکم السلام', 'وعلیکم السلام جی', 'ہیلو', 'جی ہیلو'], 'none ends': ['Walaikum salam, theek hai'] });
  assertEquals(answer('Hello')!.reply, 'Hello. Are you ready?');
  assertEquals([answer('وعلیکم السلام', { urdu: true })!.reply, answer('وعلیکم السلام', { urdu: true })!.heard], ['Ji. Aap tayyar hain?', 'Walaikum assalam']);
  // "yes?" and "ji?" want to hear it again, but only once
  all({}, { 'none goes on': ['Yes?', 'Okay?', 'Yeah?'] });
  assertEquals([answer('Yes?')!.reply, answer('جی؟', { urdu: true })!.reply], ['Are you ready?', 'Aap tayyar hain?']);
  assertEquals(result('Yes?', { then: [{ who: 'user', text: 'Yes?' }, { who: 'agent', text: 'Are you ready?' }] }), 'none ends');
  // it has been asked once more: now "yes" is the answer
  const then: CallLine[] = [{ who: 'user', text: 'Hello, yes' }, { who: 'agent', text: 'Hello. Are you ready?' }];
  assertEquals(result('Hello, yes', { then }), 'none ends');
});

Deno.test('a test call: it says that it can hear you, and the plan is read out', () => {
  all({ kind: 'test' }, {
    'plan 10-25 goes on': ['What is on my plan today?', 'My schedule for today'],
    'none goes on': ['Hello', 'Hello, can you hear me?', 'Yes', 'Okay', 'Test', 'Hello, testing', '1 2 3'],
    'none ends': ['Bye', 'No', 'Thank you, bye', 'Okay, thank you', 'Nothing'],
    model: ['Add gym at 7', 'Thank you', 'Start'],
  });
  all({ kind: 'test', urdu: true }, {
    'plan 10-25 goes on': ['Mera aaj ka plan kya hai', 'میرا آج کا پلان کیا ہے؟'],
    'plan 10-26 goes on': ['کل کا پلان کیا ہے'],
    'none goes on': ['Hello', 'السلام علیکم', 'Haan ji', 'ہیلو، آواز آ رہی ہے؟', 'Theek hai'],
    'none ends': ['Allah Hafiz', 'Nahi', 'Theek hai shukriya'],
  });
  assertEquals(answer('Hello', { kind: 'test' })!.reply, 'I can hear you well. You can ask me, for example: what is on my plan today?');
  assertEquals(answer('ہیلو', { kind: 'test', urdu: true })!.reply, 'Aap ki awaaz theek aa rahi hai. Aap pooch sakte hain, jaise: mera aaj ka plan kya hai?');
});

Deno.test('a question of the agent itself is answered to the agent', () => {
  const asked = (text: string): Call => ({ then: [{ who: 'user', text: 'x' }, { who: 'agent', text }] });
  for (const text of ['Shall I move it to 8?', 'Tomorrow at 6 is free, okay?', 'Which one do you mean?', 'Morning or evening?']) {
    all(asked(text), { model: ['Yes', 'No', 'Okay', '10'] });
  }
  all({ ...asked('Kal shaam 7 baje gym, ek ghante ke liye, add kar doon?'), urdu: true }, { model: ['Haan', 'Nahi', 'Theek hai', 'جی ہاں'] });
});

Deno.test('the answer is in their language, with Urdu script for the voice and Roman letters on the screen', () => {
  const later = answer('دس منٹ بعد', { urdu: true })!;
  assertEquals([later.heard, later.reply], ['10 minute baad', 'Theek hai, session 10 minute baad kar diya.']);
  assertEquals(answer('آدھے گھنٹے بعد', { urdu: true })!.reply_voice, 'ٹھیک ہے، سیشن تیس منٹ بعد کر دیا۔');
  assertEquals(answer('ڈیڑھ گھنٹے بعد', { urdu: true })!.reply, 'Theek hai, session dedh ghante baad kar diya.');
  assertEquals(answer('ٹھیک ہے، اللہ حافظ', { kind: 'day', urdu: true })!.heard, 'Theek hai Allah Hafiz');
  assertEquals(later.reply_voice, 'ٹھیک ہے، سیشن دس منٹ بعد کر دیا۔');
  assertEquals(answer('میں نے دوا کھا لی ہے', { kind: 'note', urdu: true })!.heard, 'Main ne dawa kha li hai');
  assertEquals(answer('Das minute baad', { urdu: true })!.heard, 'Das minute baad');
  assertEquals(answer('10 minutes later, please.')!.heard, '10 minutes later, please.');
  // English on an Urdu phone is answered in the language of the call; Urdu on an English phone in Urdu
  assertStringIncludes(answer('Not today', { urdu: true })!.reply, 'Allah Hafiz');
  assertStringIncludes(answer('Aaj nahi')!.reply, 'Allah Hafiz');
  // every line has its Urdu for the voice, and nothing in Urdu script on the screen
  const urdu = /[\u0600-\u06FF]/;
  for (const kind of ['session', 'class', 'day', 'note'] as const) {
    for (const said of ['haan', 'nahi', 'theek hai', 'shuru karo', 'das minute baad', 'aaj nahi', 'ho gaya', 'kal ka plan batao', 'allah hafiz']) {
      const r = answer(said, { kind, urdu: true });
      if (r) assert(urdu.test(r.reply_voice) && !urdu.test(r.reply) && r.reply.length > 2, `${kind}: ${said}`);
    }
  }
});

// Over noise Whisper can write one word dozens of times, and somebody is waiting on the phone.
Deno.test('a word said over and over does not hold up the call', async () => {
  const source = await Deno.readTextFile(new URL('../_shared/assistant/answers.ts', import.meta.url));
  const words = [...source.matchAll(/lexicon\(`([\s\S]*?)`\)/g)].flatMap((m) => m[1].trim().split('\n').map((line) => line.trim().split(':')[0]));
  assert(words.length > 300 && words.includes('session'), String(words.length));
  const t0 = performance.now();
  for (const word of words) {
    for (const kind of ['session', 'class', 'note'] as const) {
      for (const times of [12, 60]) answer(`aaj ${Array(times).fill(word).join(' ')} bye`, { kind });
    }
  }
  const each = (performance.now() - t0) / (words.length * 6);
  assert(each < 20, `${each} ms`); // it is a fraction of one; the search that doubled took hours
  // and it is not taken for an answer
  assertEquals(answer(Array(30).fill('haan').join(' ')), null);
});

// The questions are the app's own words (it opens every call by itself, also without internet).
Deno.test('the questions are the ones the app asks', async () => {
  const app = new URL('../../../app/src/lib/', import.meta.url);
  const said = (await Promise.all(['say.ts', 'conversation.ts'].map((f) => Deno.readTextFile(new URL(f, app))))).join('\n').replaceAll("\\'", "'");
  for (const [en, roman, urdu] of Object.values(QUESTIONS).filter((q) => q.app).map((q) => q.words)) {
    for (const text of [en, roman, urdu]) assertStringIncludes(said, text);
  }
});
