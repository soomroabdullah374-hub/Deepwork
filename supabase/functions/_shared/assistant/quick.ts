// "Call me and tell me my schedule", understood without the language model: it is what this app
// is for, so it must ring at once, also when the model is busy or its free limit is used up.
// Only when every word fits; a time, a "don't", a name or anything more goes to the model.

import { addDays } from '../time.ts';
import { type Plan, PlanSchema } from './schema.ts';

interface Grammar {
  /** What may come before it ("Hey, can you please ..."). */
  lead?: RegExp;
  /** The request to be called. */
  call: RegExp;
  /** It is about them: "me", or "tell". */
  me: RegExp;
  /** Every other word that may be in it. */
  words: Set<string>;
  today: RegExp;
  tomorrow: RegExp;
  reply: Pick<Plan, 'reply_language' | 'reply_text' | 'reply_tts'>;
}

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

const ABHI = { reply_language: 'ur-Latn' as const, reply_text: 'Abhi call aa rahi hai.', reply_tts: 'ابھی کال آ رہی ہے۔' };

// Which day to tell must be said as such: "tell me tomorrow's schedule", "kal ka schedule".
// "Call me tomorrow" is another request.
const GRAMMARS: Grammar[] = [
  {
    lead: /^(?:(?:hey|hi|hello|ok|okay|so|please|pls|plz|deep ?work|can you|could you|would you|i (?:want|need) you to|just) )+/,
    call: /(?:^| )(?:(?:call|ring|phone) me(?: up| back)?|(?:give|make) me a (?:call|ring)|make a call to me|(?:call|ring)(?= (?:and|to) (?:tell|read)))(?= |$)/,
    me: / (?:call|ring|phone|give|make|to) me | (?:tell|read) /,
    words: words(`and then to tell let know me my the read out loud aloud it what whats which schedule schedules plan plans agenda day timetable
      i ive have got do should need is are there next on for of about now right away please pls plz today todays tomorrow tomorrows all full whole`),
    today: / (?:tell|read|know) .*todays? /,
    tomorrow: / (?:tell|read|know) .*tomorrows? /,
    reply: { reply_language: 'en', reply_text: 'Calling you now.', reply_tts: 'Calling you now.' },
  },
  {
    call: /(?:^| )(?:call|phone|ring|kall) (?:karo|kro|kar|kr|karke|krke|karein|karen|karain|kijiye|kijiyega|kardo|kardein|karden|lagao|milao)(?= |$)/,
    me: / (?:mujhe|mujhay|mujhey|mujhy|muje|mujy|mujhko|mjhe|mjhy|batao|btao|bata|batain|bataen|batayen|batayein|bataiye|sunao|suna|sunaen|sunaiye) /,
    words: words(`mujhe mujhay mujhey mujhy muje mujy mujhko mjhe mjhy abhi abi zara please pls plz jaldi foran aur or phir ke kay k kar kr ka ki mera meri mere
      schedule plan kaam din batao btao bata batain bataen batayen batayein bataiye sunao suna sunaen sunaiye do dein den dain de dijiye
      kya kia hai hy he hain aaj aj kal poora pura sab`),
    today: / (?:aaj|aj) (?:ka|ki|ke|kay|k|kya|kia) /,
    tomorrow: / kal (?:ka|ki|ke|kay|k|kya|kia) /,
    reply: ABHI,
  },
  {
    call: /(?:^| )(?:کال|فون) (?:کرو|کر|کرکے|کریں|کیجیے|کیجئے|کردو|کردیں|لگاؤ|ملاؤ)(?= |$)/,
    me: / (?:مجھے|مجھ|بتاؤ|بتاو|بتا|بتائیں|بتائیے|سناؤ|سناو|سنا|سنائیں|سنائیے) /,
    words: words(`مجھے مجھ ابھی ذرا زرا پلیز جلدی فورا اور پھر کے کر کا کی میرا میری میرے شیڈول شیڈیول شڈول سکیڈول سکیجول اسکیجول پلان کام دن
      بتاؤ بتاو بتا بتائیں بتائیے سناؤ سناو سنا سنائیں سنائیے دو دیں دیجیے کیا ہے ہیں آج کل پورا سب`),
    today: / آج (?:کا|کی|کے|کیا) /,
    tomorrow: / کل (?:کا|کی|کے|کیا) /,
    reply: ABHI,
  },
];

const TODAY = /^(?:todays?|aaj|aj|آج)$/;
const TOMORROW = /^(?:tomorrows?|kal|کل)$/;

/** Lower case, one space between words, no punctuation or vowel marks; the letters of Urdu, not Arabic. */
export const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670]/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\bs[a-z]{1,4}d[a-z]{1,3}l[a-z]{0,2}\b/g, 'schedule') // however it was typed
    // "aaj kya kya karna hai" is "what do I have today"
    .replace(/\b(kya|kia)(?: kya| kia)?(?: karna| krna)?\b/g, '$1')
    .replace(/کیا(?: کیا)?(?: کرنا)?(?= |$)/g, 'کیا');

/** The plan for a plain "call me (and tell me my schedule)", or null: then the model reads it. */
export function quickPlan(text: string, today: string): Plan | null {
  const said = plain(text);
  for (const g of GRAMMARS) {
    const rest = g.lead ? said.replace(g.lead, '') : said;
    const all = ` ${rest} `;
    if (!g.call.test(rest) || !g.me.test(all)) continue;
    const others = rest.replace(g.call, ' ').split(' ').filter(Boolean);
    if (!others.every((w) => g.words.has(w))) continue;
    if (others.some((w) => TODAY.test(w)) && !g.today.test(all)) continue;
    const tomorrow = others.some((w) => TOMORROW.test(w));
    if (tomorrow && !g.tomorrow.test(all)) continue;
    return PlanSchema.parse({
      ...g.reply,
      actions: [{ type: 'add_reminder', summary: 'Call you now', mode: 'call', ...(tomorrow ? { from_date: addDays(today, 1) } : {}) }],
    });
  }
  return null;
}
