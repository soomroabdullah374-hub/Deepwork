import { assertAlmostEquals, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { recites, spokenText, transcribeQuick, transcribeSpoken } from '../_shared/assistant/stt.ts';
import { HttpError } from '../_shared/http.ts';

const seg = (text: string, no_speech_prob: number, avg_logprob: number) => ({ text, no_speech_prob, avg_logprob });

Deno.test('what Whisper makes up over silence or noise is dropped', () => {
  assertEquals(spokenText([seg(' you', 0.3, -0.4)]), '');
  assertEquals(spokenText([seg(' Thank you.', 0.05, -0.9)]), '');
  assertEquals(spokenText([seg(' شکریہ', 0.4, -0.5)]), '');
  assertEquals(spokenText([seg(' Hello', 0.7, -0.9)]), ''); // Whisper's own silence test
  assertEquals(spokenText([seg(' Something', 0.85, -0.2)]), '');
});

Deno.test('real words stay, even short ones and a clear "thank you"', () => {
  assertEquals(spokenText([seg(' Haan, kar do.', 0.02, -0.25)]), 'Haan, kar do.');
  assertEquals(spokenText([seg(' Thank you.', 0.01, -0.2)]), 'Thank you.');
  assertEquals(spokenText([seg(' Das minute baad.', 0.01, -0.3), seg(' Thank you.', 0.5, -0.5)]), 'Das minute baad.');
  assertEquals(spokenText([seg(' دس منٹ بعد کروں گا', 0.1, -0.5)]), 'دس منٹ بعد کروں گا');
});

Deno.test('the list of words to expect, recited over noise, is not an answer', () => {
  const prompt = 'Gym, Training class, Cloud Data Engineering labs';
  assertEquals(recites('Gym, Training class', prompt), true);
  assertEquals(recites('Gym, Training class, Cloud Data Engineering labs.', prompt), true);
  // naming one of them is an answer, and so is a sentence with a comma
  assertEquals(recites('Training class', prompt), false);
  assertEquals(recites('Haan, gym kar do', prompt), false);
});

Deno.test('what subtitles say about sounds is not an answer', () => {
  // measured over noise and over silence with "ur": sure of itself, and not a word was said
  assertEquals(spokenText([seg(' موسیقی', 0, -0.39)]), '');
  assertEquals(spokenText([seg(' [Music]', 0.01, -0.2)]), '');
  assertEquals(spokenText([seg(' ♪', 0.01, -0.2)]), '');
  assertEquals(spokenText([seg(' ترجمه کنید', 0, -0.39)]), '');
  assertEquals(spokenText([seg(' موسیقی کی کلاس شامل کر دو', 0, -0.1)]), 'موسیقی کی کلاس شامل کر دو');
});

Deno.test('the expected words are also noticed when they are recited in Urdu', () => {
  assertEquals(recites('شیڈول، سیشن، جم', 'Training class, شیڈول، سیشن، جم، کلاس'), true);
  assertEquals(recites('سیشن کینسل کر دو', 'Training class, شیڈول، سیشن، جم، کلاس'), false);
});

// ----- who listens: Whisper on Groq answers as `whisper` says (by the language it was told), AssemblyAI as `assembly`
type Says = { text: string; sure?: number; language?: string } | number;

async function listening<T>(answers: { whisper: Says | ((language: string | null, turbo: boolean) => Says); assembly?: Says }, run: () => Promise<T>): Promise<{ out: T; asked: string[] }> {
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    const to = String(url);
    if (to.includes('/audio/transcriptions')) {
      const form = init!.body as FormData;
      const language = form.get('language') as string | null;
      const turbo = form.get('model') === 'whisper-large-v3-turbo';
      asked.push(`${turbo ? 'turbo' : 'whisper'} ${language ?? 'any'}`);
      const says = typeof answers.whisper === 'function' ? answers.whisper(language, turbo) : answers.whisper;
      if (typeof says === 'number') return Promise.resolve(new Response('{"error":{"message":"Rate limit reached"}}', { status: says }));
      return Promise.resolve(Response.json({
        text: says.text, language: says.language ?? 'English',
        segments: says.text ? [{ text: says.text, no_speech_prob: 0.01, avg_logprob: Math.log(says.sure ?? 0.9) }] : [],
      }));
    }
    const says = answers.assembly ?? 500;
    if (to.endsWith('/upload')) {
      asked.push('assembly');
      return Promise.resolve(typeof says === 'number' ? new Response('', { status: says }) : Response.json({ upload_url: 'https://up/1' }));
    }
    if (init?.method === 'POST') return Promise.resolve(Response.json({ id: 't1' }));
    const { text, sure, language } = says as Exclude<Says, number>;
    return Promise.resolve(Response.json({ status: 'completed', text, language_code: language ?? 'ur', confidence: sure ?? 0.9 }));
  }) as typeof fetch;
  Deno.env.set('LLM_API_KEY', 'gsk_test');
  Deno.env.set('ASSEMBLYAI_API_KEY', 'test');
  try {
    return { out: await run(), asked };
  } finally {
    globalThis.fetch = real;
    Deno.env.delete('LLM_API_KEY');
    Deno.env.delete('ASSEMBLYAI_API_KEY');
  }
}
const clip = new Uint8Array(2000);

Deno.test('the assistant takes what Whisper is sure of, at once', async () => {
  for (const said of [{ text: 'Gym tomorrow at seven', language: 'English' }, { text: 'کل شام سات بجے جم', language: 'Urdu' }]) {
    const { out, asked } = await listening({ whisper: said }, () => transcribeSpoken(clip, { names: ['Gym'] }));
    assertEquals([out.text, out.language], [said.text, said.language === 'Urdu' ? 'ur' : 'en']);
    assertEquals(asked, ['whisper any']);
  }
});

Deno.test('Urdu in Hindi letters is heard once more, as Urdu', async () => {
  const heard = (language: string | null): Says =>
    language === 'ur' ? { text: 'کل شام سات بجے جم شامل کر دو', language: 'Urdu' } : { text: 'कल शाम सात बजे जिम', language: 'Hindi' };
  for (const urdu of [false, true]) {
    const { out, asked } = await listening({ whisper: heard }, () => transcribeSpoken(clip, { urdu }));
    assertEquals([out.text, out.language], ['کل شام سات بجے جم شامل کر دو', 'ur']);
    assertEquals(asked, ['whisper any', 'whisper ur']);
  }
});

Deno.test('someone who usually speaks Urdu can say a sentence in English', async () => {
  const hearing = (english: number, urdu: number) => (language: string | null): Says =>
    language === 'ur' ? { text: 'موو دی سیشن', language: 'Urdu', sure: urdu } : { text: 'Move the session', language: 'English', sure: english };
  const english = await listening({ whisper: hearing(0.87, 0.79) }, () => transcribeSpoken(clip, { urdu: true }));
  assertEquals([english.out.text, english.out.language], ['Move the session', 'en']);
  // and Urdu that sounded like English comes out as Urdu
  const urdu = await listening({ whisper: hearing(0.62, 0.9) }, () => transcribeSpoken(clip, { urdu: true }));
  assertEquals([urdu.out.text, urdu.out.language], ['موو دی سیشن', 'ur']);
});

Deno.test('AssemblyAI helps when Whisper is unsure, hears nothing, or is busy', async () => {
  const good = { text: 'کل شام سات بجے جم', sure: 0.85 };
  for (const whisper of [{ text: 'mumble', sure: 0.4 }, { text: '' }, 429, 503] as Says[]) {
    const { out, asked } = await listening({ whisper, assembly: good }, () => transcribeSpoken(clip));
    assertEquals([out.text, out.confidence], [good.text, 0.85]);
    assertEquals(asked.at(-1), 'assembly');
  }
  // neither is sure: the better one, and its doubt goes along ("say that again?")
  const { out } = await listening({ whisper: { text: 'mumble', sure: 0.5 }, assembly: { text: 'rumble', sure: 0.3 } }, () => transcribeSpoken(clip));
  assertEquals(out.text, 'mumble');
  assertAlmostEquals(out.confidence!, 0.5);
  // AssemblyAI is down: what Whisper has must do
  const alone = await listening({ whisper: { text: 'mumble', sure: 0.5 }, assembly: 500 }, () => transcribeSpoken(clip));
  assertEquals(alone.out.text, 'mumble');
  // both are down: it says so
  await assertRejects(() => listening({ whisper: 429, assembly: 500 }, () => transcribeSpoken(clip)), HttpError);
});

Deno.test('nothing was said: no words, whoever listens', async () => {
  const { out } = await listening({ whisper: { text: ' موسیقی', language: 'Urdu' }, assembly: { text: '' } }, () => transcribeSpoken(clip));
  assertEquals(out.text, '');
});

Deno.test('a call takes the language of the app, and goes on when Whisper is busy', async () => {
  const urdu = await listening({ whisper: { text: 'جی', language: 'Urdu' } }, () => transcribeQuick(clip, { urdu: true }));
  assertEquals([urdu.out.text, urdu.asked], ['جی', ['whisper ur']]);
  const english = await listening({ whisper: { text: 'Yes' } }, () => transcribeQuick(clip));
  assertEquals([english.out.text, english.asked], ['Yes', ['whisper any']]);
  const busy = await listening({ whisper: 429, assembly: { text: 'دس منٹ بعد' } }, () => transcribeQuick(clip, { urdu: true }));
  assertEquals([busy.out.text, busy.asked], ['دس منٹ بعد', ['whisper ur', 'turbo ur', 'assembly']]);
  // nothing said is an answer too, no second listener needed
  const silent = await listening({ whisper: { text: '' } }, () => transcribeQuick(clip, { urdu: true }));
  assertEquals([silent.out.text, silent.asked.length], ['', 1]);
});

Deno.test('Whisper has a quicker sister with limits of its own: she listens when it has no room, which takes no longer', async () => {
  const full = (says: Says) => (_language: string | null, turbo: boolean): Says => (turbo ? says : 429);
  const call = await listening({ whisper: full({ text: 'دس منٹ بعد', language: 'Urdu' }) }, () => transcribeQuick(clip, { urdu: true }));
  assertEquals([call.out.text, call.asked], ['دس منٹ بعد', ['whisper ur', 'turbo ur']]);
  const spoken = await listening({ whisper: full({ text: 'Gym tomorrow at seven' }) }, () => transcribeSpoken(clip));
  assertEquals([spoken.out.text, spoken.asked], ['Gym tomorrow at seven', ['whisper any', 'turbo any']]);
});
