import { assertEquals } from 'jsr:@std/assert@1';
import { notDoneYet, savedLine } from '../_shared/assistant/reply.ts';

const same = (pairs: [string, string][]) => {
  for (const [said, right] of pairs) assertEquals(notDoneYet(said), right, said);
};

Deno.test('what still waits for a yes does not sound done: the replies the model really gave', () => {
  same([
    ['Added gym every Sunday at 7 pm for 60 minutes.', "I'll add gym every Sunday at 7 pm for 60 minutes."],
    ['Added deep work session for tomorrow from 3 pm to 5 pm.', "I'll add deep work session for tomorrow from 3 pm to 5 pm."],
    ["Okay, I've updated the Training class to start at 3 pm.", "Okay, I'll update the Training class to start at 3 pm."],
    ['Sure, I’ve set a reminder to drink water in 20 minutes.', "Sure, I'll set a reminder to drink water in 20 minutes."],
    ["Okay, I've set alerts: 20 minutes before notifications and 5 minutes before calls for all sessions.", "Okay, I'll set alerts: 20 minutes before notifications and 5 minutes before calls for all sessions."],
    ['Reminder set.', 'Reminder will be set.'],
    ['Reminder set for 20 minutes from now.', 'Reminder will be set for 20 minutes from now.'],
    ['Daily call reminder stopped.', 'Daily call reminder will be stopped.'],
    ['Training class time updated to 3 pm from now on.', 'Training class time will be updated to 3 pm from now on.'],
    ['Goal added: Python seekhna', 'Goal will be added: Python seekhna'],
    ['Gym has been added for tomorrow and your class was moved to 4 pm.', 'Gym will be added for tomorrow and your class will be moved to 4 pm.'],
    ["I have added gym and moved your class to 4 pm.", "I'll add gym and move your class to 4 pm."],
    ['Done! Gym is added for Friday at 7 pm.', 'Gym will be added for Friday at 7 pm.'],
    ['Gym and milk reminder are on your plan.', 'Gym and milk reminder will be on your plan.'],
    ['Gym is now in your calendar for Friday at 7 pm.', 'Gym will be in your calendar for Friday at 7 pm.'],
    ['Gym kal shaam 7 baje add kar diya gaya hai.', 'Gym kal shaam 7 baje add karna hai.'],
    ['Kal ki class 4 baje shift kar di gayi hai.', 'Kal ki class 4 baje shift karni hai.'],
    ['Kal ki class 4 baje add kar di gayi.', 'Kal ki class 4 baje add karni hai.'],
    ['Training class ko 4 baje shift kar diya.', 'Training class ko 4 baje shift karna hai.'],
    ['Theek hai, 9:15 raat ko dawai leni ka call reminder set kar diya hai.', 'Theek hai, 9:15 raat ko dawai leni ka call reminder set karna hai.'],
    ['Maine kal shaam 7 baje gym laga diya hai.', 'Kal shaam 7 baje gym lagana hai.'],
    ['Teen sessions cancel kar diye gaye hain.', 'Teen sessions cancel karne hain.'],
    ['Reminder set ho gaya hai. Kitne baje?', 'Reminder set ho jaye ga. Kitne baje?'],
    ['Class set ho gayi hai.', 'Class set ho jaye gi.'],
    ['جم کل شام سات بجے ایڈ کر دیا گیا ہے۔', 'جم کل شام سات بجے ایڈ کرنا ہے۔'],
    ['کل کی کلاس چار بجے شفٹ کر دی گئی ہے۔', 'کل کی کلاس چار بجے شفٹ کرنی ہے۔'],
    ['میں نے ریمائنڈر سیٹ کر دیا ہے۔', 'ریمائنڈر سیٹ کرنا ہے۔'],
    ['یاد دہانی سیٹ ہو گئی ہے۔', 'یاد دہانی سیٹ ہو جائے گی۔'],
  ]);
});

Deno.test('what is right already stays as it is', () => {
  for (const fine of [
    'Your class is already on your plan at 10.',
    "The doctor is on your plan at 3, so I'll add the gym at 5.",
    'Gym tomorrow at 7 pm.',
    "I'll add gym tomorrow at 7 pm.",
    'Okay, I’ll remind you to drink water in 20 minutes.',
    'Here is the updated class.',
    'What time should the class be added?',
    'Your planned session stays.',
    'Which reminder should be removed?',
    'Got it. No call before your training class.',
    '5 minute baad aapko call kar diya jayega.',
    'Kal shaam 7 baje gym.',
    'Class ka time confirm karna hai.',
    'Kal ki class kitne baje kar doon?',
    'پانچ منٹ بعد آپ کو کال کر دیا جائے گا۔',
    'کل شام سات بجے جم۔',
    '',
  ]) assertEquals(notDoneYet(fine), fine);
});

Deno.test('what it saved by itself is said to be saved, in the language of the reply', () => {
  assertEquals(savedLine({ reply_language: 'en', reply_text: 'Gym tomorrow at 7 pm.', reply_tts: 'Gym tomorrow at 7 pm.' }),
    { reply_text: 'Saved. Gym tomorrow at 7 pm.', reply_tts: 'Saved. Gym tomorrow at 7 pm.' });
  assertEquals(savedLine({ reply_language: 'ur-Latn', reply_text: 'Kal shaam 7 baje gym.', reply_tts: 'کل شام سات بجے جم۔' }),
    { reply_text: 'Save ho gaya. Kal shaam 7 baje gym.', reply_tts: 'محفوظ ہو گیا۔ کل شام سات بجے جم۔' });
});
