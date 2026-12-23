import { assertEquals } from 'jsr:@std/assert@1';
import { callAboutDay, wantsNoCall, withCalls } from '../_shared/assistant/calls.ts';
import { type Plan, PlanSchema } from '../_shared/assistant/schema.ts';

const plan = (...actions: Record<string, unknown>[]): Plan =>
  PlanSchema.parse({ reply_language: 'en', reply_text: 'Ok.', reply_tts: 'Ok.', actions: actions.map((a) => ({ summary: 'x', ...a })) });
const times = (p: Plan) => p.actions.map((a) => [a.mode, a.lead_min, a.call_lead_min]);

Deno.test('they want no call only when they say so', () => {
  for (
    const said of [
      "Remind me at 5 to pay the bill, but don't call me",
      'Remind me at 5, no call please',
      'no calls',
      'Do not call me before my training class',
      'as a notification, not a call',
      'No need to call me',
      "I don't want you to call me for the gym",
      'just send me a notification at 6 for the laundry',
      'Only notify me at 6',
      'Remind me at 6 with a notification only',
      'remind me without calling',
      'stop calling me about class',
      'Turn off the calls for the gym',
      'switch the calls off',
      'a silent reminder at 9',
      'kal shaam 5 baje sirf notification bhejna ke kapray uthane hain, call mat karna',
      'mujhe 5 baje yaad dilana, call nahi chahiye',
      'call na karna',
      'phone mat karna bas yaad dila dena',
      'baghair call ke yaad dila dena',
      'call ke bina',
      'gym ke liye calls band kar do',
      'مجھے پانچ بجے یاد دلانا لیکن کال مت کرنا',
      'کال نہ کرنا',
      'کال نہیں چاہیے',
      'مجھے کال نہ کریں، بس یاد دلا دیں',
      'کال کی ضرورت نہیں',
      'صرف نوٹیفکیشن بھیجنا',
      'بغیر کال کے یاد دلا دینا',
      'کالز بند کر دو',
    ]
  ) assertEquals(wantsNoCall(said), true, said);

  for (
    const said of [
      'Remind me at 5 to pay the bill',
      'Notify me at 6 about the laundry',
      "Remind me to call mum at 5, don't let me forget",
      "Don't forget to call me at 5",
      "I'm not sure when, but remind me to call Ali tomorrow",
      'Send me a notification and call me at 6',
      'No, call me at 6',
      'Not today, call me tomorrow at 5',
      'Remind me to turn off the stove and call mum',
      'Har jumeraat shaam 6 baje ammi ko phone karna yaad dilana',
      'mujhe 5 baje yaad dilana bijli ka bill dena hai',
      'ammi ne phone nahi uthaya, 5 baje dobara yaad dilana',
      'kal call nahi ki thi, aaj 5 baje yaad dila dena ke Ali ko call karni hai',
      'مجھے پانچ بجے امی کو فون کرنے کی یاد دلانا',
      'کل علی نے فون نہیں اٹھایا، آج شام چھ بجے پھر یاد دلانا',
      'روز صبح آٹھ بجے مجھے کال کر کے میرا شیڈول بتاؤ',
      '',
    ]
  ) assertEquals(wantsNoCall(said), false, said);
});

Deno.test('a reminder keeps its notification and its call unless they want none', () => {
  // the model left the call out, nobody asked for that: the usual, a notification and then a call
  const bare = { type: 'add_reminder', title: 'Call mum', start_local: '2026-10-29T17:00' };
  for (const slip of [{ mode: 'notify' }, { mode: 'notify', call_lead_min: 0 }, { call_lead_min: 0 }, { lead_min: 0, call_lead_min: 0 }, { mode: 'notify', lead_min: 0 }]) {
    assertEquals(times(withCalls(plan({ ...bare, ...slip }), 'Remind me at 5 to call mum')), [[undefined, undefined, undefined]], JSON.stringify(slip));
  }
  // the times they gave stay
  assertEquals(times(withCalls(plan({ ...bare, mode: 'notify', lead_min: 45 }), 'Remind me 45 minutes before 5 to call mum')), [[undefined, 45, undefined]]);
  assertEquals(times(withCalls(plan({ ...bare, mode: 'notify', call_lead_min: 10 }), 'x')), [[undefined, undefined, 10]]);
  // "call me at 5" rings at 5, and what was right stays as it is
  assertEquals(times(withCalls(plan({ ...bare, mode: 'call' }), 'Call me at 5')), [['call', undefined, undefined]]);
  assertEquals(times(withCalls(plan({ ...bare, mode: 'call', lead_min: 0, call_lead_min: 0 }), 'Call me at 5')), [['call', 0, 0]]);
  // they want none, here or earlier in the conversation
  assertEquals(times(withCalls(plan({ ...bare, mode: 'notify' }), "Remind me at 5 to call mum, don't call me")), [['notify', undefined, undefined]]);
  assertEquals(times(withCalls(plan({ ...bare, mode: 'notify' }), 'Sirf notification bhejna, bill dena hai\nshaam 5 baje')), [['notify', undefined, undefined]]);
});

Deno.test('calls are only switched off when they ask for it', () => {
  const alerts = { type: 'set_alerts', lead_min: 45, call_lead_min: 0 };
  assertEquals(times(withCalls(plan(alerts), 'Remind me 45 minutes before everything')), [[undefined, 45, undefined]]);
  assertEquals(times(withCalls(plan(alerts), 'Remind me 45 minutes before everything, no calls')), [[undefined, 45, 0]]);
  // other changes have nothing to do with it
  const gym = plan({ type: 'add_commitment', title: 'Gym', start_local: '2026-10-29T19:00' });
  assertEquals(withCalls(gym, 'Add gym at 7'), gym);
});

Deno.test('"remind me in 20 minutes" rings in 20 minutes, not a quarter of an hour before that', () => {
  const bare = { type: 'add_reminder', title: 'Drink water', start_local: '2026-10-25T17:35' };
  const mode = (said: string, more: Record<string, unknown> = {}) => withCalls(plan({ ...bare, ...more }), said).actions[0].mode;
  for (
    const said of [
      'Remind me in 20 minutes to drink water',
      'remind me again in half an hour',
      'In 20 minutes, please remind me to drink water',
      'in an hour remind me to drink water',
      '20 minute baad yaad dilana ke pani peena hai',
      'mujhe 20 minute baad pani peene ka yaad dila dena',
      'aadhe ghante mein yaad dilana',
      'ek ghante ke baad mujhe pani yaad dilana',
      '20 mint bad yad dilana',
      'بیس منٹ بعد پانی پینا یاد دلانا',
      'مجھے ایک گھنٹے میں یاد دلا دیں',
    ]
  ) assertEquals(mode(said), 'call', said);
  assertEquals(mode('Remind me in 20 minutes to drink water', { mode: 'notify' }), 'call'); // nobody asked for that
  for (
    const said of [
      'Remind me at 5:35 to drink water',
      'The exam is in 2 hours, remind me',
      'My exam is in 2 hours remind me',
      'meeting 2 ghante mein hai yaad dila dena',
      '2 ghante baad meeting hai, yaad dilana',
      'Remind me 20 minutes before 6 to drink water',
      'meeting se 20 minute pehle yaad dilana',
      'دو گھنٹے بعد میٹنگ ہے، یاد دلانا',
    ]
  ) assertEquals(mode(said), undefined, said);
  // times they gave themselves stay, and so does "only a notification"
  assertEquals(mode('Remind me in 20 minutes', { call_lead_min: 5 }), undefined);
  assertEquals(mode('20 minute baad yaad dilana, call mat karna', { mode: 'notify' }), 'notify');
  assertEquals(mode('Remind me every day in 20 minutes', { repeat_weekdays: ['Mon'] }), undefined);
});

Deno.test('a call right now with one day of the schedule is a call about that day', () => {
  const now = { type: 'add_reminder', mode: 'call' };
  const show = (start_local: string, until_date?: string) => ({ type: 'show_schedule', start_local, until_date });
  const about = (...actions: Record<string, unknown>[]) => callAboutDay(plan(...actions), '2026-10-25').actions.map((a) => [a.type, a.from_date]);
  assertEquals(about(now, show('2026-10-26T00:00', '2026-10-26')), [['add_reminder', '2026-10-26']]);
  assertEquals(about(show('2026-10-26T00:00'), now), [['add_reminder', '2026-10-26']]);
  assertEquals(about(now, show('2026-10-25T00:00')), [['add_reminder', undefined]]);
  // a whole week is for the screen, and a call at a time or about something has its own words
  assertEquals(about(now, show('2026-10-25T00:00', '2026-10-31')).length, 2);
  assertEquals(about({ ...now, start_local: '2026-10-26T08:00' }, show('2026-10-26T00:00')).length, 2);
  assertEquals(about({ ...now, title: 'Medicine' }, show('2026-10-26T00:00')).length, 2);
});
