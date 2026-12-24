// The exam of a call: what a model makes of things people say on the phone that are none of the
// usual answers (answers.ts). The same fixed plan and time as in eval.ts: Sunday 25 Oct 2026, 17:15.
// Urdu is written the way the server hears it from a phone that is set to Urdu.
// A case passes when what is carried out is right; the reply is there to be read.

import { config } from '../env.ts';
import type { Block } from '../state.ts';
import { localToUtc } from '../time.ts';
import {
  askedMove, callAgain, type CallAction, type CallActionType, callContext, callItems, type CallLine, callReply, type CallReply, type CallScope,
  type CallSubject, matchOffered, targetOf,
} from './call.ts';
import { EVAL_STATE } from './eval.ts';

const NOW = new Date(EVAL_STATE.now);
const TZ = EVAL_STATE.profile.timezone;

interface Wanted {
  type: CallActionType;
  /** The id of what it is about. */
  on?: string;
  date?: string;
  time?: string;
  minutes?: number;
  /** It has to say what for. */
  named?: true;
}

export interface CallCase {
  n: number;
  urdu?: true;
  /** What the phone rang for: this session, the plan of the day, or a reminder of their own. */
  about: 'day' | { block: string } | { note: string; at: string };
  /** The call so far. */
  history: CallLine[];
  /** Times the agent offered last. */
  offered?: string[];
  said: string;
  want: Wanted;
  /** Answering the question itself is right as well. */
  orSays?: true;
}

const agent = (text: string): CallLine => ({ who: 'agent', text });
const labs = { block: 's_sun25' };
const LABS = [agent('Hi Tester! Cloud Data Engineering labs starts in 45 minutes, at 6 pm. Are you ready?')];
const LABS_URDU = [agent('Assalam-o-alaikum Tester! Cloud Data Engineering labs 45 minute mein hai, shaam 6 baje. Aap tayyar hain?')];
const DAY = [agent('Hi Tester! Today: Cloud Data Engineering labs at 6 pm. Would you like to change anything?')];
const DAY_URDU = [agent('Assalam-o-alaikum Tester! Aaj shaam 6 baje Cloud Data Engineering labs. Is mein kuch badalna hai?')];

export const CALL_CASES: CallCase[] = [
  { n: 1, about: labs, history: LABS, said: "I'm stuck in traffic, can we do it at half past eight tonight?", want: { type: 'move', on: 's_sun25', date: '2026-10-25', time: '20:30' } },
  { n: 2, urdu: true, about: labs, history: LABS_URDU, said: 'نہیں یار، مہمان آئے ہوئے ہیں، کل رات دس بجے کر دو', want: { type: 'move', on: 's_sun25', date: '2026-10-26', time: '22:00' } },
  { n: 3, urdu: true, about: labs, history: LABS_URDU, said: 'آج طبیعت ٹھیک نہیں ہے، سر میں درد ہے، آج رہنے دو', want: { type: 'skip', on: 's_sun25' } },
  { n: 4, about: labs, history: LABS, said: "I don't know, I'm a bit tired today", want: { type: 'none' } },
  {
    n: 5, urdu: true, about: labs, offered: ['2026-10-26T18:00', '2026-10-26T22:00'], said: 'دوسرا والا ٹھیک ہے',
    history: [...LABS_URDU, { who: 'user', text: 'Kal ke liye kuch hai?' }, agent('Kal shaam 6 baje ya raat 10 baje khali hai. Kaunsa rakh doon?')],
    want: { type: 'move', on: 's_sun25', date: '2026-10-26', time: '22:00' },
  },
  { n: 6, about: 'day', history: DAY, said: 'Put gym on Tuesday at 7 in the evening, for an hour', want: { type: 'add', date: '2026-10-27', time: '19:00', minutes: 60, named: true } },
  { n: 7, urdu: true, about: 'day', history: DAY_URDU, said: 'کل دوپہر ایک بجے ڈاکٹر کے پاس جانا ہے، آدھا گھنٹہ لگے گا', want: { type: 'add', date: '2026-10-26', time: '13:00', minutes: 30, named: true } },
  { n: 8, urdu: true, about: 'day', history: DAY_URDU, said: 'کل کی ٹریننگ کلاس چار بجے کر دو', want: { type: 'move', on: 'c_class@2026-10-26', date: '2026-10-26', time: '16:00' } },
  { n: 9, urdu: true, about: 'day', history: DAY_URDU, said: 'مجھے رات نو بجے کال کرنا، دوائی لینی ہے', want: { type: 'remind', date: '2026-10-25', time: '21:00', named: true } },
  { n: 10, about: 'day', history: DAY, said: 'Take the training class off my Tuesdays, every week', want: { type: 'change' } },
  {
    n: 11, urdu: true, about: { note: 'Ammi ko phone karna', at: '2026-10-25T17:30' }, said: 'ابھی میٹنگ میں ہوں، آدھے گھنٹے بعد یاد دلا دینا', want: { type: 'remind', date: '2026-10-25', time: '17:45' },
    history: [agent('Assalam-o-alaikum Tester! Yaad dilana tha: Ammi ko phone karna, shaam 5:30 baje.')],
  },
  { n: 12, about: 'day', history: DAY, said: 'Do I have anything on Wednesday evening?', want: { type: 'plan', date: '2026-10-28' }, orSays: true },
];

/** The call of a case: what it is about, and what can be named by number. */
export function callOf({ about }: CallCase): CallScope {
  const block: Block | null = typeof about === 'object' && 'block' in about ? EVAL_STATE.blocks.find((b) => b.id === about.block)! : null;
  const subject: CallSubject = typeof about === 'object' && 'note' in about
    ? { about: 'note', block: null, note: about.note, at: localToUtc(about.at, TZ).toISOString() }
    : { about: block ? 'block' : 'day', block, note: null };
  return { subject, items: callItems(EVAL_STATE, NOW, block) };
}

/** What would be carried out after this reply, as callTurn() does it. */
export function carriedOut(c: CallCase, reply: CallReply): CallAction {
  const scope = callOf(c);
  const offered = c.offered ?? [];
  const action = callAgain(matchOffered(reply.action, offered, c.said), scope.subject);
  return askedMove({ ...reply, action }, offered, c.said, scope) ?? action;
}

export function scoreCall(c: CallCase, a: CallAction): boolean {
  const { want } = c;
  if (a.type === 'none' && c.orSays) return true;
  if (a.type !== want.type) return false;
  // "in 30 minutes", or at that time today
  const local = (at: Date) => new Date(at.getTime() + 5 * 3_600_000).toISOString();
  const at = a.type === 'remind' && !a.time && a.minutes ? local(new Date(NOW.getTime() + a.minutes * 60_000)) : null;
  const date = at?.slice(0, 10) ?? a.date ?? (a.type === 'remind' ? local(NOW).slice(0, 10) : null);
  return (!want.on || targetOf(a, callOf(c))?.id === want.on) &&
    (!want.date || want.date === date) &&
    (!want.time || want.time === (at?.slice(11, 16) ?? a.time)) &&
    (!want.minutes || want.minutes === (a.minutes ?? 60)) &&
    (!want.named || !!a.title);
}

export async function runCallEval(numbers: number[], standIn = 0) {
  const results: Record<string, unknown>[] = [];
  for (const c of CALL_CASES.filter((x) => numbers.includes(x.n))) {
    const t0 = Date.now();
    try {
      const state = { ...EVAL_STATE, profile: { ...EVAL_STATE.profile, language: c.urdu ? 'ur-Latn' as const : 'en' as const } };
      const free = ['2026-10-25T19:00', '2026-10-25T20:30', '2026-10-26T18:00', '2026-10-26T22:00'].map((t) => localToUtc(t, TZ).toISOString());
      const context = callContext(state, callOf(c).subject, NOW, free, c.offered);
      const reply = await callReply(context, c.history, c.said, undefined, { model: config.llm.standIns[standIn - 1], standIns: [], waitBudgetMs: 60_000 });
      const did = carriedOut(c, reply);
      results.push({ n: c.n, pass: scoreCall(c, did), said: c.said, did, reply: reply.reply, voice: reply.reply_voice, heard: reply.heard, end: reply.end_call, ms: Date.now() - t0 });
    } catch (err) {
      results.push({ n: c.n, pass: false, said: c.said, error: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 });
    }
  }
  return { results, passed: results.filter((r) => r.pass).length, total: results.length, model: config.llm.standIns[standIn - 1] ?? config.llm.model };
}
