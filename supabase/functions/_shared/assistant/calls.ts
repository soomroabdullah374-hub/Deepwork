// Every reminder and everything planned comes with a notification and then a call: that is what
// this app is for. The model now and then leaves the call out although nobody asked for that,
// so whether there is one depends on what they said themselves.

import { plain } from './quick.ts';
import type { Plan, PlanAction } from './schema.ts';

/** On words with one space between them and one at both ends. */
const NO_CALL = [
  // "don't call me", "no phone calls please", "I don't want you to call", "turn off the calls"
  / (?:no|not|without|dont|do not|never|stop|skip|disable|mute|cancel|remove|off)(?: (?:a|an|any|all|the|my|more|me|want|need|you|to|be|by|with|get|have|give|make|send|phone|please|pls|plz))* (?:calls?|calling|ring|ringing|phone me) /,
  / calls (?:are |is |to )?off /,
  // "just a notification", "notification only", "silently"
  / (?:only|just|simply)(?: [a-z]+){0,4} notif[a-z]* | notif[a-z]*(?: me)? only | silent(?:ly)? | quietly /,
  // "call mat karna", "phone na karna", "call ki zaroorat nahi", "calls band kar do"; "call nahi ki" is about the past
  / (?:calls?|kall|kal[ei]n|phone|fone)(?: (?:ki|ka|ke|ko|karne|karna|krna|zaroorat|zarurat|zrurat|koi|mujhe|bilkul|please|pls|plz))* (?:mat|mt|na|nah|nahi|nahin|nhi|nai|band|bnd|off|hata|hatao|khatam)(?! (?:ki|kiya|kia|a+[iy]a?[iy]?|hu[iaw]?[iy]?|lag[ai]|mil[ai]|uth[a-z]*|k[a]?r (?:sak|pay)[a-z]*) ) /,
  / (?:mat|na|nahi) (?:calls?|phone) k/,
  / (?:baghair|bagair|baghayr|bagher|bina|bena)(?: kisi)? (?:calls?|phone) | (?:calls?|phone) (?:ke|k|kay) (?:baghair|bagair|baghayr|bagher|bina|bena) /,
  / (?:sirf|srf|bas|bass|faqat)(?: [a-z]+){0,3} (?:notif[a-z]*|message|msg) | notif[a-z]* (?:hi|bas|sirf) | (?:khamoshi|chupke) se /,
  // the same in Urdu script
  / (?:کال|کالز|کالیں|فون)(?: (?:کی|کا|کے|کو|کرنے|کرنا|ضرورت|کوئی|مجھے|بالکل|پلیز))* (?:مت|نہ|نا|نہیں|بند|آف|ہٹا|ہٹاؤ|ختم)(?! (?:کی|کیا|آئی|آیا|ہوئی|ہوا|لگی|لگا|ملی|ملا|اٹھ[^ ]*|کر (?:سک|پای)[^ ]*) ) /,
  / (?:مت|نہ|نہیں) (?:کال|فون) کر/,
  / (?:بغیر|بنا|بلا)(?: کسی)? (?:کال|فون) | (?:کال|فون) کے (?:بغیر|بنا) /,
  / (?:صرف|بس|فقط)(?: [^ ]+){0,3} (?:نوٹ[یف][^ ]*|نوٹس|میسج) | نوٹ[یف][^ ]* (?:ہی|بس|صرف) | (?:خاموشی|چپکے) سے /,
];

/** They want no call: "don't call me", "only a notification", "call mat karna". "No, call me" is something else. */
export const wantsNoCall = (said: string): boolean =>
  said.split(/[,.;:!?،۔؟\n]+/).some((part) => NO_CALL.some((form) => form.test(` ${plain(part)} `)));

/**
 * "Remind me in 20 minutes", "aadhe ghante baad yaad dilana": the phone rings in 20 minutes, not the
 * usual quarter of an hour before that. "The exam is in two hours, remind me" is the time of the exam.
 */
const FROM_NOW = [
  / (?:remind|call|ring|phone)(?: me)?(?: again| back)? in (?:about )?(?:[0-9]+|an?|one|two|three|five|ten|fifteen|twenty|thirty|half)(?: [a-z0-9]+){0,2} (?:minutes?|mins?|hours?|hrs?) /,
  /(?<! (?:is|are|be|its|starts?|begins?|due|ends?|opens?|closes?|leaves?|leaving)) in (?:about )?(?:[0-9]+|an?|one|two|three|five|ten|fifteen|twenty|thirty|half)(?: [a-z0-9]+){0,2} (?:minutes?|mins?|hours?|hrs?) (?:please )?(?:remind|call|ring|phone) /,
  / (?:minutes?|minat|mint|mins?|ghant[aeiy]+|hours?) (?:(?:ke |k |kay )?(?:baa?d)|mein|main|me|mai)(?: (?!hai |hain |he |hy |h |hoga |hogi )[a-z0-9]+){0,7} (?:yaad|yad|remind|call|kall|phone) /,
  / (?:منٹ|گھنٹے|گھنٹہ|گھنٹوں) (?:(?:کے )?بعد|میں)(?: (?!ہے |ہیں |ہوگا |ہوگی )[^ ]+){0,7} (?:یاد|کال|فون) /,
];

/** The plan with the calls that were left out without being asked. `said`: everything they said in this conversation. */
export function withCalls(plan: Plan, said: string): Plan {
  if (wantsNoCall(said)) return plan;
  const only = plan.actions.filter((a) => a.type === 'add_reminder').length === 1;
  // "In 20 minutes, remind me": that comma parts nothing
  const parts = said.replace(/((?:^|[.!?\n])\s*in [^,.!?\n]{1,24}(?:minute|min|hour|hr)s?),/gi, '$1').split(/[,.;:!?،۔؟\n]+/);
  const fromNow = only && parts.some((part) => FROM_NOW.some((form) => form.test(` ${plain(part)} `)));
  const withCall = (a: PlanAction): PlanAction => {
    if (fromNow && a.type === 'add_reminder' && a.start_local && !a.mode && !a.repeat_weekdays?.length && !a.lead_min && !a.call_lead_min) {
      return { ...a, mode: 'call' };
    }
    const off = a.call_lead_min === 0;
    if (a.type === 'set_alerts' && off) return { ...a, call_lead_min: undefined };
    // "call me at 5" rings at 5: no minutes before is right there
    if (a.type !== 'add_reminder' || a.mode === 'call' || (!off && a.mode !== 'notify')) return a;
    return { ...a, mode: undefined, lead_min: a.lead_min || undefined, call_lead_min: a.call_lead_min || undefined };
  };
  return { ...plan, actions: plan.actions.map(withCall) };
}

const REMIND = / (?:remind[a-z]*|yaad|yad|یاد) /;
const THEIR_PLAN = / (?:schedule|plan|plans|agenda|day|din|kya|شیڈول|پلان|دن|کیا) /;

/**
 * "Call me at 6 and remind me to take my medicine" is one call about the medicine. The model now
 * and then makes it two: a call that doesn't say what it is for, and a question when to remind.
 */
export function callInTwo(plan: Plan, said: string): string | null {
  const words = ` ${plain(said)} `;
  if (!REMIND.test(words) || THEIR_PLAN.test(words)) return null;
  const call = plan.actions.find((a) => a.type === 'add_reminder' && a.mode === 'call' && a.start_local && !a.title);
  const rest = plan.actions.some((a) => a.type === 'clarify' || (a.type === 'add_reminder' && a !== call && a.start_local === call?.start_local));
  if (!call || !rest) return null;
  return `They want one call at ${call.start_local!.slice(11, 16)}, about what they want to be reminded of. Make both one add_reminder with that as its title and mode "call", and ask nothing about its time.`;
}

/**
 * "Give me a ring and go through my plan for tomorrow": a call right now and one day's schedule are
 * one thing, the call about that day. As two, the call would tell today's.
 */
export function callAboutDay(plan: Plan, today: string): Plan {
  const calls = plan.actions.filter((a) => a.type === 'add_reminder' && a.mode === 'call' && !a.start_local && !a.title);
  const days = plan.actions.filter((a) => a.type === 'show_schedule');
  const day = days[0]?.start_local?.slice(0, 10);
  if (calls.length !== 1 || days.length !== 1 || !day || (days[0].until_date && days[0].until_date !== day)) return plan;
  const about = { ...calls[0], from_date: calls[0].from_date ?? (day === today ? undefined : day) };
  return { ...plan, actions: plan.actions.filter((a) => a !== days[0]).map((a) => (a === calls[0] ? about : a)) };
}
