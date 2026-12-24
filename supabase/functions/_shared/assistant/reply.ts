// What the assistant says about the changes it proposes. Nothing is saved before they confirm it,
// but the model likes to report: "Reminder set.", "Gym add kar diya gaya hai." Whoever hears that
// puts the phone away, nothing was saved, and no call ever comes.

import { guessReplyLanguage } from './planner.ts';
import type { Plan } from './schema.ts';

/** How it is done → what to do. */
const VERBS: Record<string, string> = {
  added: 'add', set: 'set', scheduled: 'schedule', rescheduled: 'reschedule', booked: 'book', created: 'create', moved: 'move',
  shifted: 'shift', changed: 'change', updated: 'update', adjusted: 'adjust', switched: 'switch', cancelled: 'cancel', canceled: 'cancel',
  removed: 'remove', deleted: 'delete', stopped: 'stop', turned: 'turn', saved: 'save', planned: 'plan', put: 'put',
};
const DID = Object.keys(VERBS).join('|');
const ALSO = '(?:(?:just|now|also|already|successfully) )*';
const LEAD = /^((?:ok(?:ay)?|sure|alright|all right|great|perfect|no problem|of course|got it)[,.!:]? )?/i;
const DONE = /^(?:done|all done|all set|saved)[.!:,]*$/i;
const I_DID = new RegExp(`^(?:(?:i|we)(?:['’]ve| have)? )?${ALSO}(${DID})(?= )`, 'i');
const AND_DID = new RegExp(`\\b(and|then) ${ALSO}(${DID})\\b`, 'gi');
const WAS_DONE = new RegExp(`\\b(?:(?:has|have) ${ALSO}been|is|are|was|were) ${ALSO}(${DID})\\b`, 'gi');
/** "Reminder set for ...", not "the updated class" or "should be set". */
const NOUN_DONE = new RegExp(`^((?:(?!\\b(?:here|is|are|was|were|will|can|could|should|would|must|may|do|does|did|has|have|to|be|not|no)\\b|['’]ll)[^,;])*?\\b(?!(?:a|an|the|your|my|our|this|that|every|any|and)\\b)[\\w’'-]+) (${DID})\\b(?! (?:your|the|a|an|my|it|them|this|that)\\b)`, 'i');

/** "Gym is on your plan now." What is there already, or a reason, stays. */
const IS_THERE = /\b(?:is|are)(?: (?:now|also|both))* ((?:on|in) your (?:plan|schedule|calendar|week))\b/gi;
const AS_IT_IS = /\b(?:already|so|but|because|since)\b/i;

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function english(sentence: string): string {
  if (/\?\s*$/.test(sentence)) return sentence;
  const lead = LEAD.exec(sentence)?.[1] ?? '';
  const rest = sentence.slice(lead.length);
  if (I_DID.test(rest)) {
    const to = (did: string) => VERBS[did.toLowerCase()];
    return `${lead}I'll ${rest.replace(I_DID, (_, did: string) => to(did)).replace(AND_DID, (_, and: string, did: string) => `${and} ${to(did)}`)}`;
  }
  return lead + (AS_IT_IS.test(rest) ? rest : rest.replace(IS_THERE, 'will be $1'))
    .replace(WAS_DONE, 'will be $1')
    .split(/((?:,|;| and| but) )/)
    .map((part) => part.replace(NOUN_DONE, '$1 will be $2'))
    .join('');
}

/** "kar diya gaya hai" → "karna hai", "ho gayi hai" → "ho jaye gi": it agrees with what it is about. */
const KAR_DIYA =
  /(?<![a-z])(kar|laga|hata|rakh|badal|bana|daal|dal|likh|rok|bhej|de) (diya|dia|di|dee|diye|die|liya|lia|li|liye)(?: (?:gaya|gya|gayi|gai|gaye|gae|chuka|chuki|chuke))?(?: (hain|hen|hai|hay|he|h))?(?![a-z])(?! ja)/gi;
const HO_GAYA = /(?<![a-z])(ho|lag|ban|badal|hat) (gaya|gya|gayi|gai|gaye|gae|chuka|chuki|chuke)(?: (hain|hen|hai|hay|he|h))?(?![a-z])/gi;
const MAINE = /(^|[.!,] )(?:mai?n ?ne|mein ?ne|maine|mainay|hum ?ne) (\S)/gi;

function romanUrdu(text: string): string {
  const many = (is?: string) => /^he?a?i?n$/i.test(is ?? '');
  const open = text
    .replace(KAR_DIYA, (_, verb: string, did: string, is?: string) => {
      const [to, be] = /[dl](?:i|ee)$/i.test(did) ? ['ni', many(is) ? 'hain' : 'hai'] : /e$/i.test(did) ? ['ne', 'hain'] : ['na', 'hai'];
      return `${verb}${to} ${be}`;
    })
    .replace(HO_GAYA, (_, verb: string, did: string, is?: string) =>
      `${verb} ${/e$/i.test(did) ? 'jayein ge' : /i$/i.test(did) ? (many(is) ? 'jayein gi' : 'jaye gi') : 'jaye ga'}`);
  return open === text ? text : open.replace(MAINE, (_, before: string, first: string) => before + (/[.!] $|^$/.test(before) ? first.toUpperCase() : first));
}

/** Letters of Urdu, without its punctuation. */
const L = '\\u0620-\\u06D3\\u06D5-\\u06FF';
const KAR_DIYA_URDU = new RegExp(
  `(?<![${L}])(کر|لگا|ہٹا|رکھ|بدل|بنا|ڈال|لکھ|روک|بھیج|دے) (دیا|دی|دیے|دئیے|دیئے|لیا|لی|لیے)(?: (?:گیا|گئی|گئے|چکا|چکی|چکے))?(?: (ہے|ہیں))?(?![${L}])(?! جا)`, 'g');
const HO_GAYA_URDU = new RegExp(`(?<![${L}])(ہو|لگ|بن|بدل|ہٹ) (گیا|گئی|گئے|چکا|چکی|چکے)(?: (ہے|ہیں))?(?![${L}])`, 'g');

function urdu(text: string): string {
  const open = text
    .replace(KAR_DIYA_URDU, (_, verb: string, did: string, is?: string) => {
      const [to, be] = /^(?:دی|لی)$/.test(did) ? ['نی', is ?? 'ہے'] : /ا$/.test(did) ? ['نا', 'ہے'] : ['نے', 'ہیں'];
      return `${verb === 'دے' ? 'دی' : verb}${to} ${be}`;
    })
    .replace(HO_GAYA_URDU, (_, verb: string, did: string, is?: string) =>
      `${verb} ${/ے$/.test(did) ? 'جائیں گے' : /ی$/.test(did) ? (is === 'ہیں' ? 'جائیں گی' : 'جائے گی') : 'جائے گا'}`);
  return open === text ? text : open.replace(/(^|[۔،!] )(?:میں|ہم) نے /g, '$1');
}

/** The reply for changes that still wait for a yes: "Added gym at 7" → "I'll add gym at 7". */
export function notDoneYet(text: string, language: Plan['reply_language'] = guessReplyLanguage(text)): string {
  const said = romanUrdu(urdu(text));
  if (language !== 'en') return said;
  const sentences = said.split(/(?<=[.!?]) +/).filter((s) => !DONE.test(s));
  return capital(sentences.map((s) => english(s.replace(/^done[,:!] +/i, ''))).join(' '));
}

const SAVED: Record<Plan['reply_language'], [text: string, voice: string]> = {
  en: ['Saved.', 'Saved.'],
  'ur-Latn': ['Save ho gaya.', 'محفوظ ہو گیا۔'],
  ur: ['محفوظ ہو گیا۔', 'محفوظ ہو گیا۔'],
};

/** The reply for changes that were saved by themselves (a setting of theirs). */
export function savedLine(plan: Pick<Plan, 'reply_language' | 'reply_text' | 'reply_tts'>): Pick<Plan, 'reply_text' | 'reply_tts'> {
  const [text, voice] = SAVED[plan.reply_language];
  return { reply_text: `${text} ${plan.reply_text}`.trim(), reply_tts: `${voice} ${plan.reply_tts || plan.reply_text}`.trim() };
}
