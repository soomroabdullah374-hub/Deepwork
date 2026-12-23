import { assertEquals } from 'jsr:@std/assert@1';
import type { chatJson } from '../_shared/assistant/llm.ts';
import { forVoice } from '../_shared/assistant/script.ts';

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
