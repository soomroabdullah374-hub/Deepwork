// What an Urdu voice reads out has to be in Urdu script: it cannot read English letters. And
// someone who reads Urdu in Roman letters gets those on the screen.

import { config } from '../env.ts';
import { chatJson } from './llm.ts';
import type { Plan } from './schema.ts';

export const URDU_SCRIPT = /[\u0600-\u06FF]/;

const SCHEMA = { type: 'object', additionalProperties: false, required: ['urdu'], properties: { urdu: { type: 'string' } } };
const ASK =
  'Write the Roman Urdu text in Urdu script, word for word, for a voice that reads it aloud. Numbers and times as they are spoken: "das minute" is "دس منٹ", "8:30 baje" is "ساڑھے آٹھ بجے". Names and English words may stay in English letters.';

/**
 * The model now and then gives the words for the voice in English letters. `voice` as it is
 * when it is fine, else `text` written again by the small model, which has a limit of its own;
 * without an answer the app reads it with another voice.
 */
export async function forVoice(voice: string, text: string, ask: typeof chatJson = chatJson): Promise<string> {
  if (URDU_SCRIPT.test(voice)) return voice;
  if (!text.trim() || URDU_SCRIPT.test(text)) return text;
  try {
    const { data } = await ask([{ role: 'system', content: ASK }, { role: 'user', content: text }], SCHEMA, 'urdu_script', {
      model: config.llm.fallbackModel,
      reasoningEffort: 'low',
      maxTokens: 900,
      waitBudgetMs: 0,
    });
    const urdu = String((data as { urdu?: unknown } | null)?.urdu ?? '').trim();
    if (URDU_SCRIPT.test(urdu)) return urdu;
  } catch (err) {
    console.warn('no Urdu script for the voice', (err as Error).message);
  }
  return voice || text;
}

const ROMAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['roman'], properties: { roman: { type: 'array', items: { type: 'string' } } },
};
const ASK_ROMAN =
  'Each text in the list is Urdu. Write each one in Roman Urdu, word for word, the way people in Pakistan type it on a phone: "امی کو فون کرنا" is "Ammi ko phone karna", "شام پانچ بجے" is "shaam 5 baje". Return them in the same order, as many as you got.';

/**
 * The plan for someone whose app is in Roman Urdu, when the model wrote Urdu script after all:
 * the small model writes everything they get to see again. The voice keeps the Urdu script.
 */
export async function inRomanLetters(plan: Plan, ask: typeof chatJson = chatJson): Promise<Plan> {
  const shown = [plan.reply_text, ...plan.actions.flatMap((a) => [a.summary, a.title, a.question, ...(a.options ?? [])])];
  const urdu = [...new Set(shown.filter((t): t is string => !!t && URDU_SCRIPT.test(t)))];
  if (!urdu.length) return plan;
  let roman: string[] = [];
  try {
    const { data } = await ask([{ role: 'system', content: ASK_ROMAN }, { role: 'user', content: JSON.stringify(urdu) }], ROMAN_SCHEMA, 'roman_urdu', {
      model: config.llm.fallbackModel,
      reasoningEffort: 'low',
      maxTokens: 1200,
      waitBudgetMs: 0,
    });
    const list = (data as { roman?: unknown } | null)?.roman;
    roman = Array.isArray(list) ? list.map((t) => String(t).trim()) : [];
  } catch (err) {
    console.warn('no Roman letters for the plan', (err as Error).message);
  }
  if (roman.length !== urdu.length || roman.some((t) => !t || URDU_SCRIPT.test(t))) return plan;
  const write = <T extends string | undefined>(t: T): T => (urdu.includes(t ?? '') ? roman[urdu.indexOf(t!)] : t) as T;
  return {
    ...plan,
    ...(URDU_SCRIPT.test(plan.reply_text)
      ? { reply_language: 'ur-Latn' as const, reply_text: write(plan.reply_text), reply_tts: URDU_SCRIPT.test(plan.reply_tts) ? plan.reply_tts : plan.reply_text }
      : {}),
    actions: plan.actions.map((a) => ({ ...a, summary: write(a.summary), title: write(a.title), question: write(a.question), options: a.options?.map(write) })),
  };
}
