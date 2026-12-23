// What the resolver asks when something is missing: in English, in Roman Urdu, and in Urdu
// script for the voice. (Questions the model asks itself are already in their language.)

/** English, Roman Urdu, Urdu script. */
export type Question = [en: string, romanUrdu: string, urdu: string];

export const ASK = {
  more: ['Could you say a little more?', 'Thora aur bata dein?', 'تھوڑا اور بتا دیں؟'] as Question,
  name: ['What should I call it?', 'Is ka naam kya rakhoon?', 'اس کا نام کیا رکھوں؟'] as Question,
  when: (what: string): Question => [`When should ${what} be?`, `${what} kab rakhna hai?`, `${what} کب رکھنا ہے؟`],
  whenPassed: (what: string): Question => [
    `That time has already passed. When should ${what} be?`,
    `Woh waqt guzar chuka hai. ${what} kab rakhna hai?`,
    `وہ وقت گزر چکا ہے۔ ${what} کب رکھنا ہے؟`,
  ],
  sessionGoal: ['Which goal is this session for?', 'Yeh session kis goal ke liye hai?', 'یہ سیشن کس گول کے لیے ہے؟'] as Question,
  whichMove: ['Which session should I move?', 'Kaun sa session shift karna hai?', 'کون سا سیشن شفٹ کرنا ہے؟'] as Question,
  whichMoveOf: (what: string): Question => [`Which ${what} should I move?`, `Kis din ki ${what} shift karni hai?`, `کس دن کی ${what} شفٹ کرنی ہے؟`],
  moveTo: (what: string): Question => [`When should I move ${what} to?`, `${what} ko kis waqt par shift karna hai?`, `${what} کو کس وقت پر شفٹ کرنا ہے؟`],
  moveToPassed: [
    'That time has already passed. When should it move to?',
    'Woh waqt guzar chuka hai. Is ko kab par shift karna hai?',
    'وہ وقت گزر چکا ہے۔ اس کو کب پر شفٹ کرنا ہے؟',
  ] as Question,
  whichCancel: ['Which session should I cancel?', 'Kaun sa session cancel karna hai?', 'کون سا سیشن کینسل کرنا ہے؟'] as Question,
  whichRemove: ['Which commitment should I remove?', 'Kaun si cheez hatani hai?', 'کون سی چیز ہٹانی ہے؟'] as Question,
  whichRemoveOf: (what: string): Question => [`Which ${what} should I remove?`, `Kis din ki ${what} hatani hai?`, `کس دن کی ${what} ہٹانی ہے؟`],
  whichRhythm: [
    'Which goal or weekly commitment should change?',
    'Kis goal ya har haftay wali cheez ko badalna hai?',
    'کس گول یا ہر ہفتے والی چیز کو بدلنا ہے؟',
  ] as Question,
  whatChanges: [
    'What should change: the days, the time or the length?',
    'Kya badalna hai: din, waqt ya duration?',
    'کیا بدلنا ہے: دن، وقت یا دورانیہ؟',
  ] as Question,
  goalName: ['What is the goal called?', 'Goal ka naam kya hai?', 'گول کا نام کیا ہے؟'] as Question,
  goalBy: (what: string): Question => [`By when do you want to finish ${what}?`, `${what} kab tak mukammal karna hai?`, `${what} کب تک مکمل کرنا ہے؟`],
  goalDays: (what: string): Question => [
    `On which days, and at what time, will you work on ${what}?`,
    `${what} par kin dinon mein aur kis waqt kaam karna hai?`,
    `${what} پر کن دنوں میں اور کس وقت کام کرنا ہے؟`,
  ],
  goalNoDay: (what: string): Question => [
    `None of those days comes before the deadline. On which days will you work on ${what}?`,
    `Deadline se pehle in mein se koi din nahi aata. ${what} par kin dinon mein kaam karna hai?`,
    `ڈیڈ لائن سے پہلے ان میں سے کوئی دن نہیں آتا۔ ${what} پر کن دنوں میں کام کرنا ہے؟`,
  ],
  remindWhen: ['When should I remind you?', 'Kab yaad dilaoon?', 'کب یاد دلاؤں؟'] as Question,
  remindPassed: [
    'That time has already passed. When should I remind you?',
    'Woh waqt guzar chuka hai. Kab yaad dilaoon?',
    'وہ وقت گزر چکا ہے۔ کب یاد دلاؤں؟',
  ] as Question,
  callWhen: ['When should I call you?', 'Kab call karoon?', 'کب کال کروں؟'] as Question,
  callPassed: [
    'That time has already passed. When should I call you?',
    'Woh waqt guzar chuka hai. Kab call karoon?',
    'وہ وقت گزر چکا ہے۔ کب کال کروں؟',
  ] as Question,
  whichReminder: ['Which reminder should I stop?', 'Kaun si yaad dehani band karni hai?', 'کون سی یاد دہانی بند کرنی ہے؟'] as Question,
  howLongBefore: [
    'How many minutes before should I remind you or call you?',
    'Kitne minute pehle yaad dilaoon ya call karoon?',
    'کتنے منٹ پہلے یاد دلاؤں یا کال کروں؟',
  ] as Question,
  whichAlerts: ['Which one do you mean?', 'Aap ka matlab kis se hai?', 'آپ کا مطلب کس سے ہے؟'] as Question,
};

/** Tappable answers; they are read by the person and then by the model, never spoken. */
export const OPTION = {
  tomorrow: ['Tomorrow', 'Kal', 'کل'] as Question,
  everyDay: ['Every day', 'Har roz', 'ہر روز'] as Question,
  weekdays: ['Weekdays', 'Peer se Juma', 'پیر سے جمعہ'] as Question,
  twoWeeks: ['In 2 weeks', '2 hafte mein', '2 ہفتے میں'] as Question,
  oneMonth: ['In 1 month', '1 mahine mein', '1 مہینے میں'] as Question,
  threeMonths: ['In 3 months', '3 mahine mein', '3 مہینے میں'] as Question,
  remind30: ['Remind me 30 min before', '30 minute pehle yaad dilana', '30 منٹ پہلے یاد دلانا'] as Question,
  call10: ['Call me 10 min before', '10 minute pehle call karna', '10 منٹ پہلے کال کرنا'] as Question,
  noCalls: ['No calls', 'Call na karna', 'کال نہ کرنا'] as Question,
  dailyCall: ['The daily call', 'Rozana wali call', 'روزانہ والی کال'] as Question,
  days: [
    ['Sun', 'Itwaar', 'اتوار'],
    ['Mon', 'Peer', 'پیر'],
    ['Tue', 'Mangal', 'منگل'],
    ['Wed', 'Budh', 'بدھ'],
    ['Thu', 'Jumeraat', 'جمعرات'],
    ['Fri', 'Juma', 'جمعہ'],
    ['Sat', 'Hafta', 'ہفتہ'],
  ] as Question[],
};

