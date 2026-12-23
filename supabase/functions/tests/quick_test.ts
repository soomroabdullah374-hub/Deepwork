import { assertEquals } from 'jsr:@std/assert@1';
import { quickPlan } from '../_shared/assistant/quick.ts';
import { resolvePlan } from '../_shared/assistant/resolve.ts';
import { fakeDb, makeState, NOW } from './fixtures.ts';

// "Call me and tell me my schedule" is what this app is for: it must ring even when the
// language model is busy, so these are understood without it.
const TODAY = '2026-10-25';

const NOW_PHRASES = [
  'Call me',
  'call me now',
  'Call me and tell me my schedule',
  'Call me and tell me what schedule I have.',
  'Please call me and tell me what I have today',
  'Can you call me and read out my plan for today?',
  'Hey DeepWork, call me right now!',
  'ring me and tell me my schedule',
  'Phone me and tell me the plan',
  'Give me a call and tell me my schedule',
  'I want you to call me and let me know my schedule',
  'Make a call to me and tell me what I have to do today',
  'call me and tell me my shedule',
  'mujhe call karo',
  'Mujhe abhi call karo aur mera schedule batao',
  'mujhe call kar ke aaj ka schedule bata do',
  'call karo aur schedule sunao',
  'mujhe phone karo aur batao aaj kya hai',
  'mujhe call karke batao aaj kya kya karna hai',
  'mujhe call kar do',
  'مجھے کال کرو اور میرا شیڈول بتاؤ',
  'مجھے ابھی کال کریں۔',
  'مجھے کال کر کے بتاؤ آج کیا کیا کرنا ہے',
];

const TOMORROW_PHRASES = [
  "Call me and tell me tomorrow's schedule",
  'call me and tell me what I have tomorrow',
  'mujhe call karo aur kal ka schedule batao',
  'مجھے کال کرو اور کل کا شیڈول بتاؤ',
];

// a time, a repeat, a "don't", someone else, or something more: all for the model
const OTHER_PHRASES = [
  'Call me at 5',
  'call me in 10 minutes',
  'Call me tomorrow',
  'Call me tomorrow and tell me my schedule',
  'mujhe kal call karna',
  'mujhe kal call kar ke schedule batao',
  'Call me every morning and tell me my schedule',
  'mujhe roz subah call kar ke schedule batao',
  "Don't call me",
  'mujhe call mat karo',
  'mujhe call na karna',
  'Call my mum',
  'ammi ko call karna yaad dilana',
  'Call me and add gym at 7',
  'Call me about my medicine',
  'Tell me my schedule',
  'aaj ka schedule kya hai?',
  'my phone plan',
  'Add a call with Ali tomorrow',
  'Tell me about my call today',
  'Will you call me?',
  'mujhe call karna hai',
  'Kisi ko call karna hai',
  'Cancel the call',
  '',
];

Deno.test('"call me" and "call me and tell me my schedule" need no model', async () => {
  for (const [phrases, day] of [[NOW_PHRASES, undefined], [TOMORROW_PHRASES, '2026-10-26']] as const) {
    for (const text of phrases) {
      const plan = quickPlan(text, TODAY);
      const state = makeState();
      const [a] = plan ? await resolvePlan(plan, { state, now: NOW }, fakeDb(state)) : [];
      assertEquals([a?.type, a?.status, a?.local_date], ['call_now', 'info', day], text);
    }
  }
});

Deno.test('anything more than that goes to the model', () => {
  for (const text of OTHER_PHRASES) assertEquals(quickPlan(text, TODAY), null, text);
});

Deno.test('the answer is in the language they used, with Urdu script for the voice', () => {
  const english = quickPlan('Call me', TODAY)!;
  assertEquals([english.reply_language, english.reply_text, english.reply_tts], ['en', 'Calling you now.', 'Calling you now.']);
  const roman = quickPlan('mujhe call karo', TODAY)!;
  assertEquals([roman.reply_language, roman.reply_text], ['ur-Latn', 'Abhi call aa rahi hai.']);
  assertEquals(quickPlan('مجھے کال کرو', TODAY)!.reply_tts, 'ابھی کال آ رہی ہے۔');
});
