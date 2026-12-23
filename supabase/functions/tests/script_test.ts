import { assertEquals } from 'jsr:@std/assert@1';
import type { chatJson } from '../_shared/assistant/llm.ts';
import { PlanSchema } from '../_shared/assistant/schema.ts';
import { forVoice, inRomanLetters } from '../_shared/assistant/script.ts';

type Ask = typeof chatJson;
const answers = (data: unknown, seen: { model?: string; text?: string }[] = []): Ask => (messages, _schema, _name, opts) => {
  seen.push({ model: opts?.model, text: messages.at(-1)?.content });
  return Promise.resolve({ data, model: 'm', mode: 'plain' as const });
};
const never: Ask = () => Promise.reject(new Error('not asked'));

Deno.test('words for the Urdu voice are in Urdu script, whatever the model gave', async () => {
  // as they should be: nothing to do, and nobody is asked
  assertEquals(await forVoice('ٹھیک ہے، دس منٹ بعد۔', 'Theek hai, das minute baad.', never), 'ٹھیک ہے، دس منٹ بعد۔');
  // English letters: written again by the small model, which has a limit of its own
  const seen: { model?: string; text?: string }[] = [];
  assertEquals(await forVoice('Theek hai, das minute baad.', 'Theek hai, das minute baad.', answers({ urdu: ' ٹھیک ہے، دس منٹ بعد۔ ' }, seen)), 'ٹھیک ہے، دس منٹ بعد۔');
  assertEquals(await forVoice('', 'Theek hai.', answers({ urdu: 'ٹھیک ہے۔' }, seen)), 'ٹھیک ہے۔');
  assertEquals(seen, [
    { model: 'openai/gpt-oss-20b', text: 'Theek hai, das minute baad.' },
    { model: 'openai/gpt-oss-20b', text: 'Theek hai.' },
  ]);
  // they are reading Urdu script already, or there is nothing to say
  assertEquals([await forVoice('', 'ٹھیک ہے۔', never), await forVoice('', '', never)], ['ٹھیک ہے۔', '']);
  // no answer, or not in Urdu script either: the call goes on with what there is
  assertEquals(await forVoice('Theek hai.', 'Theek hai.', never), 'Theek hai.');
  assertEquals(await forVoice('', 'Theek hai.', answers({ urdu: 'Theek hai.' })), 'Theek hai.');
  assertEquals(await forVoice('', 'Theek hai.', answers(null)), 'Theek hai.');
});

Deno.test('someone who reads Urdu in Roman letters never gets Urdu script to read', async () => {
  const plan = (over: Record<string, unknown> = {}) =>
    PlanSchema.parse({
      reply_language: 'ur', reply_text: 'شام پانچ بجے یاد دلاؤں گا۔', reply_tts: '',
      actions: [{ type: 'add_reminder', summary: 'Add reminder', title: 'امی کو فون کرنا', start_local: '2026-10-29T17:00' }], ...over,
    });
  // the model did as it was told: nobody is asked
  const right = plan({ reply_language: 'ur-Latn', reply_text: 'Theek hai.', reply_tts: 'ٹھیک ہے۔', actions: [{ type: 'none', summary: 'x' }] });
  assertEquals(await inRomanLetters(right, never), right);
  // it did not: the small model writes everything they see again, and the voice keeps the Urdu
  const seen: { model?: string; text?: string }[] = [];
  const out = await inRomanLetters(plan(), answers({ roman: ['Shaam 5 baje yaad dilaoonga.', 'Ammi ko phone karna'] }, seen));
  assertEquals([out.reply_language, out.reply_text, out.reply_tts], ['ur-Latn', 'Shaam 5 baje yaad dilaoonga.', 'شام پانچ بجے یاد دلاؤں گا۔']);
  assertEquals([out.actions[0].title, out.actions[0].summary, out.actions[0].start_local], ['Ammi ko phone karna', 'Add reminder', '2026-10-29T17:00']);
  assertEquals(seen, [{ model: 'openai/gpt-oss-20b', text: JSON.stringify(['شام پانچ بجے یاد دلاؤں گا۔', 'امی کو فون کرنا']) }]);
  // a question and its answers too; the same words are written once
  const ask = await inRomanLetters(
    plan({ actions: [{ type: 'clarify', summary: 'کب؟', question: 'کب؟', options: ['آج', 'کل', 'Friday'] }] }),
    answers({ roman: ['Shaam 5 baje yaad dilaoonga.', 'Kab?', 'Aaj', 'Kal'] }),
  );
  assertEquals([ask.actions[0].summary, ask.actions[0].question, ask.actions[0].options], ['Kab?', 'Kab?', ['Aaj', 'Kal', 'Friday']]);
  // no answer, or not what was asked for: better the plan as it is than none
  for (const bad of [never, answers({ roman: ['Aik'] }), answers({ roman: ['شام', 'امی'] }), answers(null)]) assertEquals(await inRomanLetters(plan(), bad), plan());
});
