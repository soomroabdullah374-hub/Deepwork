// Builds the planner's context from the user's data and asks the LLM for a plan:
// strict JSON schema, temperature 0, Zod validation, one retry with the validation
// error, then a polite "say it again" if the second answer is still unusable.

import { config } from '../env.ts';
import { withCalls } from './calls.ts';
import { type ChatMessage, chatJson, type ChatOptions } from './llm.ts';
import { buildSystemPrompt, type PromptContext } from './prompt.ts';
import { describeIssues, type Plan, PLAN_JSON_SCHEMA, type PlanAction, PlanSchema } from './schema.ts';
import { forVoice, inRomanLetters, URDU_SCRIPT } from './script.ts';
import type { AppState } from '../state.ts';
import { addDays, hhmm, localDate, localStamp, localTime, longDayLabel, weekdayOf, WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../time.ts';

const ROMAN_URDU_HINTS =
  /\b(kal|aaj|parson|subah|shaam|sham|raat|dopahar|baje|kar do|kardo|rakh do|daal do|hata do|badal do|shift kar|har|itwaar|peer|mangal|budh|jumeraat|juma|ghanta|mere|mera|wala|wale|ko|ka|ki|hai)\b/i;

export function guessReplyLanguage(text: string): 'en' | 'ur-Latn' {
  return URDU_SCRIPT.test(text) || ROMAN_URDU_HINTS.test(text) ? 'ur-Latn' : 'en';
}

/** The fixed reply when speech or the model's answer can't be used. */
export function sayAgainPlan(language: 'en' | 'ur-Latn' | 'ur'): Plan {
  if (language === 'en') {
    const text = "Sorry, I didn't catch that. Could you say it again?";
    return {
      reply_language: 'en',
      reply_text: text,
      reply_tts: text,
      actions: [{ type: 'clarify', summary: 'Say it again', question: text, options: [] } as Plan['actions'][number]],
    };
  }
  return {
    reply_language: 'ur-Latn',
    reply_text: 'Maaf kijiye, main samajh nahi saka. Dobara keh dein?',
    reply_tts: 'معاف کیجیے، میں سمجھ نہیں سکا۔ دوبارہ کہہ دیں؟',
    actions: [
      {
        type: 'clarify',
        summary: 'Dobara kahein',
        question: 'Maaf kijiye, main samajh nahi saka. Dobara keh dein?',
        options: [],
      } as Plan['actions'][number],
    ],
  };
}

/** At most this many sessions go into the prompt (the next ones; a full plan would not fit). */
const MAX_SESSIONS = 24;

/** The CONTEXT block of the system prompt, in the user's local time. */
export function promptContext(state: AppState, now: Date): PromptContext {
  const { profile } = state;
  const tz = profile.timezone;
  const today = localDate(now, tz);
  const lastDay = addDays(today, 14);
  const weekAgo = addDays(today, -7);

  // Short ids: a uuid costs more tokens than the rest of its line, and models misspell them.
  const ids: Record<string, string> = {};
  const counts: Record<string, number> = {};
  const ref = (letter: string, id: string): string => {
    const short = `${letter}${(counts[letter] = (counts[letter] ?? 0) + 1)}`;
    ids[short] = id;
    return short;
  };

  const goalRefs = new Map<string, string>();
  const goals = state.goals
    .filter((g) => g.status !== 'done')
    .map((g) => {
      const id = ref('g', g.id);
      goalRefs.set(g.id, id);
      return {
        id,
        title: g.title,
        ...(g.status === 'active' ? {} : { status: g.status }),
        ...(g.start_date && g.start_date > today ? { starts: g.start_date } : {}),
        deadline: g.deadline,
        ...(g.rule ? { weekdays: dayNames(g.rule.weekdays), start_time: hhmm(g.rule.start_time), duration_min: g.rule.duration_min } : {}),
        ...alerts(g.rule),
      };
    });

  // Sessions from today on, plus last week's missed ones (so "move Saturday's missed
  // session" can move the real one).
  const sessions = state.blocks
    .filter((b) => b.kind === 'session' && b.status !== 'cancelled')
    .filter((b) => {
      const d = localDate(b.starts_at, tz);
      return (d >= today && d < lastDay) || (b.status === 'missed' && d >= weekAgo);
    })
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
    .slice(0, MAX_SESSIONS)
    .map((b) => {
      const day = localDate(b.starts_at, tz);
      const goal = b.goal_id ? goalRefs.get(b.goal_id) : undefined;
      return [
        ref('s', b.id),
        `${WEEKDAYS_SHORT[weekdayOf(day)]} ${localStamp(b.starts_at, tz)}-${localTime(b.ends_at, tz)}`,
        `${b.title}${goal ? ` (${goal})` : ''}`,
        ...(b.status === 'planned' ? [] : [b.status]),
      ].join(' | ');
    });

  const commitments = state.commitments
    .filter((c) => !c.one_off_date || c.one_off_date >= today)
    .map((c) => ({
      id: ref('c', c.id),
      title: c.title,
      ...(c.one_off_date ? { date: c.one_off_date } : { weekdays: dayNames(c.weekdays) }),
      start_time: hhmm(c.start_time),
      duration_min: c.duration_min,
      ...alerts(c),
    }));

  const reminders = [
    ...(profile.daily_call_at
      ? [{ id: DAILY_CALL, about: 'their schedule', mode: 'call', time: hhmm(profile.daily_call_at), weekdays: 'every day' }]
      : []),
    ...state.reminders.filter((r) => r.enabled).map((r) => ({
      id: ref('r', r.id),
      about: r.about === 'schedule' ? 'their schedule' : r.title,
      ...(r.mode === 'notify' ? { mode: r.mode } : {}),
      time: hhmm(r.at_time),
      ...(r.on_date ? { date: r.on_date } : { weekdays: r.weekdays.length === 7 ? 'every day' : dayNames(r.weekdays) }),
      ...alerts(r),
    })),
  ];

  return {
    timezone: tz,
    nowLocal: `${longDayLabel(today)}, ${localTime(now, tz)}`,
    weekday: WEEKDAYS_LONG[weekdayOf(today)],
    goals,
    sessions,
    commitments,
    reminders,
    facts: facts(state, today),
    calendar: calendarLine(today),
    romanUrdu: profile.language === 'ur-Latn',
    ids,
  };
}

const ID_FIELDS = ['goal_id', 'session_id', 'commitment_id', 'reminder_id'] as const;

/** The model's short ids → the real ones (anything else stays, and is not found later). */
export function withRealIds(plan: Plan, ids: Record<string, string>): Plan {
  return { ...plan, actions: plan.actions.map((a) => mapIds(a, (id) => ids[id] ?? id)) };
}

/** A saved plan as the model wrote it, for the next question in the same conversation. */
export function withShortIds(plan: Plan, ids: Record<string, string>) {
  const short = new Map(Object.entries(ids).map(([ref, id]) => [id, ref]));
  return {
    ...plan,
    actions: plan.actions.map((a) => ({
      ...mapIds(a, (id) => short.get(id) ?? id),
      ...(a.repeat_weekdays ? { repeat_weekdays: dayNames(a.repeat_weekdays) } : {}),
      ...(a.rule?.weekdays ? { rule: { ...a.rule, weekdays: dayNames(a.rule.weekdays) } } : {}),
    })),
  };
}

/** With numbers for days, the model was now and then a day off ("har jumeraat" became a Friday). */
const dayNames = (days: number[]): string[] => days.map((d) => WEEKDAYS_SHORT[d]);

/** Something weekly whose first day is none of its days: one of the two is a slip. */
function wrongDay(plan: Plan): string | null {
  for (const { start_local, repeat_weekdays: days } of plan.actions) {
    const first = start_local?.slice(0, 10);
    // "every weekday from tomorrow" may begin on a Saturday
    if (!first || !days?.length || days.length > 3 || days.includes(weekdayOf(first))) continue;
    return `${first} is a ${WEEKDAYS_SHORT[weekdayOf(first)]}, but repeat_weekdays says ${dayNames(days).join(', ')}. Look again at which day they said.`;
  }
  return null;
}

function mapIds(a: PlanAction, to: (id: string) => string): PlanAction {
  const out = { ...a };
  for (const field of ID_FIELDS) if (out[field]) out[field] = to(out[field]);
  return out;
}

/** The daily call has no row of its own (it is a setting); this is its id for the model. */
export const DAILY_CALL = 'daily_call';

/** Only when it differs from the usual times, so most goals say nothing. */
const alerts = (of: { lead_min: number | null; call_lead_min: number | null } | null) => ({
  ...(of?.lead_min != null ? { notify_min_before: of.lead_min } : {}),
  ...(of?.call_lead_min != null ? { call_min_before: of.call_lead_min } : {}),
});

function facts(state: AppState, today: string): string {
  const { profile, streak } = state;
  const tz = profile.timezone;
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const week = state.blocks.filter((b) => {
    const d = localDate(b.starts_at, tz);
    return b.kind === 'session' && d >= monday && d <= today;
  });
  const count = (status: string) => week.filter((b) => b.status === status).length;
  const minutes = week.reduce((sum, b) => sum + (b.status === 'done' ? b.minutes_done ?? 0 : 0), 0);
  const notified = profile.default_lead_min ? `a notification ${profile.default_lead_min} min before` : 'no notification before';
  const called = profile.call_for === 'off' || !profile.default_call_min
    ? 'no calls'
    : `a call ${profile.default_call_min} min before${profile.call_for === 'focus' ? ' focus sessions' : ''}`;
  return `Usual alerts for everything on their plan and every reminder: ${notified}, ${called}.\n` +
    `This week since Monday: ${minutes} min focused, ${count('done')} sessions done, ${count('missed')} missed, ${count('skipped')} skipped. Streak: ${streak.count} days.`;
}

export function calendarLine(today: string, days = 15): string {
  const labels = ['today', 'tomorrow', 'day after tomorrow'];
  return Array.from({ length: days }, (_, i) => {
    const d = addDays(today, i);
    return `${WEEKDAYS_SHORT[weekdayOf(d)]} ${d}${labels[i] ? ` (${labels[i]})` : ''}`;
  }).join(', ');
}

export interface PlanResult {
  plan: Plan;
  model: string | null;
  attempts: number;
  /** The model's raw JSON, kept in assistant_runs for the eval set. */
  raw: unknown;
  /** What the last answer took from the provider's limit. */
  tokens?: { prompt: number; answer: number };
}

/** The smaller model stood in: its plans are good enough to propose, not to save unseen. */
export const fromFallback = (model: string | null) => !!model && model === config.llm.fallbackModel && model !== config.llm.model;

/**
 * Ask the model for a plan. `history` carries an earlier exchange when the user answers
 * one of the assistant's questions (its plan through withShortIds()); `said` is then everything
 * in their own words, without what the assistant wrote around it.
 */
export async function planWithLlm(
  text: string,
  ctx: PromptContext,
  history: ChatMessage[] = [],
  { said = text, ...opts }: ChatOptions & { said?: string } = {},
): Promise<PlanResult> {
  // Someone is waiting for the answer, and the app gives up after 30 seconds.
  opts = { maxTokens: 2000, moreTokens: 3500, fallbackModel: config.llm.fallbackModel, patienceMs: 4000, waitBudgetMs: 12_000, ...opts };
  let messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt(ctx) },
    ...history,
    { role: 'user', content: text },
  ];
  let raw: unknown = null;
  let model: string | null = null;
  let tokens: PlanResult['tokens'];
  let plan: Plan | null = null;
  let attempts = 0;
  while (attempts < 2) {
    let out;
    try {
      out = await chatJson(messages, PLAN_JSON_SCHEMA as unknown as Record<string, unknown>, 'deepwork_plan', opts);
    } catch (err) {
      // Provider errors (no key, rejected key, outage) go to the app as they are, unless there is a plan already.
      if (plan) break;
      throw err;
    }
    attempts++;
    raw = out.data;
    model = out.model;
    tokens = out.tokens;
    const parsed = PlanSchema.safeParse(out.data);
    if (parsed.success) plan = parsed.data;
    const complaint = parsed.success ? wrongDay(parsed.data) : `That JSON does not match the schema (${describeIssues(parsed.error)}).`;
    if (!complaint) break;
    messages = [
      ...messages,
      { role: 'assistant', content: JSON.stringify(out.data) },
      { role: 'user', content: `${complaint} Return the corrected JSON object only.` },
    ];
  }
  if (!plan) return { plan: sayAgainPlan(guessReplyLanguage(text)), model, attempts, raw, tokens };
  plan = withCalls(withRealIds(plan, ctx.ids), said);
  if (ctx.romanUrdu) plan = await inRomanLetters(plan);
  if (plan.reply_language !== 'en') plan.reply_tts = await forVoice(plan.reply_tts, plan.reply_text);
  return { plan, model, attempts, raw, tokens };
}
