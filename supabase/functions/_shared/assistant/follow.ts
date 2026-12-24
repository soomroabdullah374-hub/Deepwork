// What they say next, while a plan is on the screen: "no, make it 8", "yes, and remind me to buy
// milk at 5". The model then reads the earlier request and its plan too. What it leaves out
// without being asked stays: nothing they asked for may get lost without a word.

import type { ChatMessage, ChatOptions } from './llm.ts';
import { type PlanResult, planWithLlm, sayAgainPlan, withShortIds } from './planner.ts';
import type { PromptContext } from './prompt.ts';
import { plain } from './quick.ts';
import { MUTATING_TYPES, type ResolvedAction } from './resolve.ts';
import { ActionSchema, type Plan, type PlanAction } from './schema.ts';

export interface Earlier {
  transcript: string;
  plan: Plan;
  /**
   * `waiting`: they have not said yes yet. `done`: they have, or it only was a question.
   * `gone`: they said no, or took it back.
   */
  now: 'waiting' | 'done' | 'gone';
}

/** The request before this one. `left`: what they took out of its plan. */
export function earlier(run: { transcript: string; plan: Plan; checks: ResolvedAction[]; applied_at: string | null; undone_at: string | null }, left: number[]): Earlier {
  const { transcript, plan, checks } = run;
  if (run.undone_at) return { transcript, plan, now: 'gone' };
  if (run.applied_at || !checks.some((c) => MUTATING_TYPES.includes(c.type) || c.type === 'clarify')) return { transcript, plan, now: 'done' };
  const open = stillOpen(plan, checks, left);
  return open.actions.length ? { transcript, plan: open, now: 'waiting' } : { transcript, plan, now: 'gone' };
}

/** The earlier plan without what is done, impossible, or taken out by hand (`left`). */
export const stillOpen = (plan: Plan, checks: ResolvedAction[], left: number[]): Plan => ({
  ...plan,
  actions: plan.actions.filter((_, i) =>
    !left.includes(i) && checks[i]?.status !== 'invalid' && (checks[i]?.type === 'clarify' || MUTATING_TYPES.includes(checks[i]?.type))
  ),
});

/** What the model gets to read, and `said`: their own words that the plan goes back to. */
export function followUp(earlier: Earlier, text: string, ids: Record<string, string>): { text: string; history: ChatMessage[]; said: string } {
  const history: ChatMessage[] = [
    { role: 'user', content: earlier.transcript },
    { role: 'assistant', content: JSON.stringify(withShortIds(earlier.plan, ids)) },
  ];
  const now = `Now they say: ${text}\n`;
  const said = `${earlier.transcript}\n${text}`;
  switch (earlier.now) {
    case 'done':
      return { history, said: text, text: `(That is done; what they confirmed is saved, and in the calendar above.)\n${now}Return only what is new now.` };
    case 'gone':
      return { history, said, text: `(They did not want that: nothing of it is saved.)\n${now}Return only what they want now.` };
    case 'waiting':
      return {
        history,
        said,
        text: `(They have not said yes yet: nothing of that is saved.)\n${now}` +
          'Return the whole plan again: every change of it that still stands, corrected if they correct it, and what they add.',
      };
  }
}

/** Then the model decides what stays. */
const TAKES_BACK =
  / (?:no|nope|not|dont|do not|never|instead|rather|cancel|forget|leave|skip|drop|remove|delete|without|only|just|(?:change|make) (?:it|that|this|the)|wrong|actually|nahin?|nhi|nai|mat|na|chh?or[a-z]*|chh?od[a-z]*|rehn[ae]y?|hata[a-z]*|badal[a-z]*|jagah|bajaye?|sirf|ghalat|نہیں|نہ|مت|چھوڑ[^ ]*|رہنے|ہٹا[^ ]*|بدل[^ ]*|جگہ|بجائے|صرف|غلط|کینسل|منسوخ) /;
const ONE_MORE = / (?:and|also|too|plus|another|more|second|extra|again|bhi|aur|or|phir|اور|بھی|پھر) /;

const isChange = (a: PlanAction) => a.type !== 'none' && a.type !== 'clarify' && a.type !== 'show_schedule' && !isNow(a);
/** "Call me now", "start now". */
const isNow = (a: PlanAction) => a.type === 'start_now' || (a.type === 'add_reminder' && a.mode === 'call' && !a.start_local);

const target = (a: PlanAction) => [a.type, a.goal_id, a.session_id, a.commitment_id, a.reminder_id].join('|');
const same = (a: PlanAction, b: PlanAction) =>
  target(a) === target(b) && plain(a.title ?? '') === plain(b.title ?? '') && a.start_local === b.start_local;
/** The same thing, perhaps at another time or with another name. */
const sameThing = (a: PlanAction, b: PlanAction) =>
  (!!a.title && plain(a.title) === plain(b.title ?? '')) ||
  (target(a) === target(b) && (!a.title || !b.title || a.start_local === b.start_local));

/** Everything an action does; two that differ only in their wording are equal. */
const does = (a: PlanAction) => JSON.stringify({ ...ActionSchema.parse(a), summary: '' });

/** "Leave the gym", and the answer is the same plan again, gym and all. */
function notHeard(open: Plan, next: Plan, text: string): string | null {
  if (!TAKES_BACK.test(` ${plain(text)} `)) return null;
  const [before, now] = [open, next].map((p) => p.actions.filter(isChange).map(does).sort().join());
  return before && before === now ? `That is the earlier plan again, but they said "${text}". Leave out what they no longer want, or correct it.` : null;
}

const SAY_AGAIN = [sayAgainPlan('en'), sayAgainPlan('ur-Latn')].map((p) => p.reply_text);
const withoutQuestion = (s: string) => s.replace(/[^.!?؟۔]*[?؟]\s*$/, '').trim();

/** The plan for `text`, with what was still open before it (stillOpen()) and is not mentioned any more. */
export function keepOpen(open: Plan, next: Plan, text: string): Plan {
  const before = open.actions.filter(isChange);
  if (!before.length) return next;
  if (next.actions.some(isNow)) {
    // a call must ring at once, not after a yes; the app still has the earlier plan
    const others = next.actions.filter((a) => isChange(a) && !before.some((b) => same(a, b)));
    if (!others.length) return { ...next, actions: next.actions.filter(isNow) };
  }
  const words = ` ${plain(text)} `;
  if (TAKES_BACK.test(words)) return next;
  const changes = next.actions.filter(isChange);
  const more = ONE_MORE.test(words);
  if (more && changes.length > before.length) return next;
  const kept = before.filter((a) => !changes.some((b) => (more ? same : sameThing)(a, b)));
  if (!kept.length) return next;
  // the question is then whether to save what waits
  const again = next.actions.some((a) => SAY_AGAIN.includes(a.question ?? ''));
  const rest = again ? [] : next.actions.filter((a) => a.type !== 'none');
  return {
    ...next,
    ...(again ? { reply_text: withoutQuestion(next.reply_text), reply_tts: withoutQuestion(next.reply_tts) } : {}),
    actions: [...kept, ...rest].slice(0, 8),
  };
}

/** planWithLlm() for something said in a conversation: `before` is what came right before it. */
export async function planNext(before: Earlier | null, text: string, ctx: PromptContext, opts: ChatOptions = {}): Promise<PlanResult> {
  if (!before) return await planWithLlm(text, ctx, [], opts);
  const next = followUp(before, text, ctx.ids);
  const waiting = before.now === 'waiting';
  const result = await planWithLlm(next.text, ctx, next.history, {
    ...opts,
    said: next.said,
    wrong: waiting ? (plan) => notHeard(before.plan, plan, text) : undefined,
  });
  return waiting ? { ...result, plan: keepOpen(before.plan, result.plan, text) } : result;
}
