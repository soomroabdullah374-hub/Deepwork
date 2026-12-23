// What an Urdu voice reads out has to be in Urdu script: it cannot read English letters.

import { config } from '../env.ts';
import { chatJson } from './llm.ts';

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
