// Speech to text, in English and Urdu (mixed Roman Urdu speech is still Urdu speech).
//
// Whisper (large-v3 on Groq) listens first: it answers within a second. The free Groq plan
// allows only ten clips a minute and a hundred a day, so its quicker sister (large-v3-turbo,
// with limits of its own) takes over when it has no room. AssemblyAI is the ear after that, and
// for the assistant also when Whisper is unsure. It takes about four seconds: upload, transcribe
// with the language detected, ask until it is done.

import { config } from '../env.ts';
import { fetchWithTimeout, HttpError } from '../http.ts';

const API = 'https://api.assemblyai.com/v2';

export interface Transcript {
  text: string;
  language: string | null;
  confidence: number | null;
}

/** Below this the words are a guess, and it is better to ask again. */
export const LOW_CONFIDENCE = 0.6;

// ───────────────────────── AssemblyAI

const ROMAN_WORDS = [
  'baje', 'kal', 'aaj', 'parson', 'subah', 'shaam', 'dopahar', 'raat', 'sawa', 'sarhe', 'paune', 'ghanta',
  'itwaar', 'peer', 'mangal', 'budh', 'jumeraat', 'juma', 'hafta', 'har', 'cancel kar do', 'shift kar do',
  'add kar do', 'hata do', 'DeepWork',
];

// Most capable request first; each later one drops a parameter some models refuse.
function requestBodies(audioUrl: string, terms: string[]): Record<string, unknown>[] {
  const detection = {
    language_detection: true,
    language_detection_options: { expected_languages: ['en', 'ur'], fallback_language: 'auto' },
  };
  return [
    { audio_url: audioUrl, speech_models: ['universal-3-pro', 'universal-2'], ...detection, ...(terms.length ? { keyterms_prompt: terms } : {}) },
    { audio_url: audioUrl, speech_models: ['universal-3-pro', 'universal-2'], ...detection },
    { audio_url: audioUrl, speech_model: 'universal', ...detection },
    { audio_url: audioUrl, language_detection: true },
  ];
}

// Urdu said with an accent, quietly or with English words mixed in is sometimes detected as
// English and written out phonetically ("Kalsam Sat Bhagi…"), with low word confidence.
// Such results get a second pass as Urdu, and the more confident transcript wins.
const URDU_RETRY_BELOW = 0.8;

function urduBodies(audioUrl: string, terms: string[]): Record<string, unknown>[] {
  return [
    { audio_url: audioUrl, speech_models: ['universal-3-pro', 'universal-2'], language_code: 'ur', ...(terms.length ? { keyterms_prompt: terms } : {}) },
    { audio_url: audioUrl, speech_models: ['universal-3-pro', 'universal-2'], language_code: 'ur' },
    { audio_url: audioUrl, speech_model: 'universal', language_code: 'ur' },
    { audio_url: audioUrl, language_code: 'ur' },
  ];
}

async function transcribe(audio: Uint8Array<ArrayBuffer>, names: string[]): Promise<Transcript> {
  const key = config.assemblyAiKey;
  if (!key) {
    throw new HttpError(503, 'stt_not_configured', 'Voice input is not set up yet: add ASSEMBLYAI_API_KEY to the Supabase Edge Function secrets.');
  }
  const auth = { authorization: key };

  const up = await fetchWithTimeout(`${API}/upload`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/octet-stream' },
    body: audio,
  }, 30_000);
  if (up.status === 401) throw new HttpError(503, 'stt_auth', 'The AssemblyAI key was rejected.');
  if (!up.ok) throw new HttpError(502, 'stt_failed', 'Could not upload the recording.');
  const { upload_url } = await up.json();

  const terms = [...new Set([...names, ...ROMAN_WORDS])].filter((t) => t.trim().length > 1 && t.split(/\s+/).length <= 6).slice(0, 100);
  const first = await run(auth, requestBodies(upload_url, terms));
  if (first.language !== 'en' || (first.confidence ?? 1) >= URDU_RETRY_BELOW || !first.text) return first;
  try {
    const urdu = await run(auth, urduBodies(upload_url, terms));
    return urdu.text && (urdu.confidence ?? 0) > (first.confidence ?? 0) ? urdu : first;
  } catch {
    return first;
  }
}

/** Submit with the first request body AssemblyAI accepts, then wait for the transcript. */
async function run(auth: { authorization: string }, bodies: Record<string, unknown>[]): Promise<Transcript> {
  let job: { id: string } | null = null;
  let lastError = '';
  for (const body of bodies) {
    const res = await fetchWithTimeout(`${API}/transcript`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, 20_000);
    if (res.ok) {
      job = await res.json();
      break;
    }
    lastError = `${res.status} ${(await res.text()).slice(0, 200)}`;
    if (res.status !== 400) break;
  }
  if (!job) {
    console.error('assemblyai submit failed', lastError);
    throw new HttpError(502, 'stt_failed', 'Could not start the transcription.');
  }

  const started = Date.now();
  while (Date.now() - started < 45_000) {
    await new Promise((r) => setTimeout(r, 700));
    const res = await fetchWithTimeout(`${API}/transcript/${job.id}`, { headers: auth }, 15_000);
    if (!res.ok) continue;
    const t = await res.json();
    if (t.status === 'completed') {
      return {
        text: (t.text ?? '').trim(),
        language: t.language_code ?? null,
        // Word-level confidence only: language confidence is naturally low for mixed
        // English and Roman Urdu speech even when every word was heard right.
        confidence: typeof t.confidence === 'number' ? t.confidence : null,
      };
    }
    if (t.status === 'error') {
      console.error('assemblyai error', t.error);
      throw new HttpError(422, 'stt_failed', 'I could not hear that clearly. Please try again.');
    }
  }
  throw new HttpError(504, 'stt_timeout', 'Transcription took too long. Please try again.');
}

// ───────────────────────── Whisper
// Urdu speakers get language "ur" (Urdu script out; Whisper otherwise often writes Urdu
// speech in Hindi letters). Whisper makes up words for silence and noise ("you",
// "Thank you.", "موسیقی"), so what is probably not speech is dropped.

export interface WhisperSegment {
  text: string;
  no_speech_prob?: number;
  avg_logprob?: number;
}

// What Whisper says over silence or noise, said on its own.
const STOCK = new Set([
  'you', 'thank you', 'thanks', 'thank you very much', 'thanks for watching', 'thank you for watching',
  'bye', 'so', 'okay', 'ok', 'the end', 'subscribe', 'شکریہ', 'سبسکرائب کریں', 'اللہ حافظ',
]);
// What subtitles say about sounds: never an answer, however sure Whisper is of it.
const SOUNDS = new Set(['', 'music', 'applause', 'silence', 'موسیقی', 'میوزک', 'تالیاں', 'خاموشی', 'ترجمه کنید']);
const plain = (t: string) => t.toLowerCase().replace(/[.,!?…۔،؟"'♪*()[\]]/g, ' ').replace(/\s+/g, ' ').trim();

/** The words that were really spoken: segments that are probably silence or noise go. */
export function spokenText(segments: WhisperSegment[]): string {
  const kept = segments.filter((s) => {
    const noSpeech = s.no_speech_prob ?? 0;
    const logprob = s.avg_logprob ?? 0;
    if (SOUNDS.has(plain(s.text))) return false;
    if (noSpeech >= 0.6 && logprob <= -0.7) return false; // Whisper's own silence test
    if (noSpeech >= 0.8) return false; // almost surely not speech
    // a stock phrase over something that may not be speech at all
    return !(STOCK.has(plain(s.text)) && (noSpeech >= 0.2 || logprob <= -0.6));
  });
  return kept.map((s) => s.text).join('').trim();
}

/** Over noise Whisper sometimes recites the words it was told to expect: "Gym, Training class". */
export const recites = (text: string, prompt: string): boolean => /[,،]/.test(text) && plain(prompt).includes(plain(text));

interface Clip {
  /** What the phone recorded; default the m4a of the app. */
  mime?: string;
  /** Names this person uses: goals, classes. */
  names?: string[];
  /** Their app speaks Urdu. */
  urdu?: boolean;
}

// Words that come out wrong without a hint: "dedh" became "deal", "jumeraat" a word that does
// not exist. Single words and no phrases, because Whisper may recite them over noise. English
// speech stays English with them.
const URDU_WORDS = 'شیڈول، سیشن، جم، کلاس، پڑھائی، ڈاکٹر، امی، پرسوں، جمعرات، صبح، دوپہر، شام، رات، ساڑھے، سوا، پونے، ڈیڑھ';

/** Without a Groq key there is no Whisper, and AssemblyAI does it all. */
const hasWhisper = () => config.llm.provider === 'groq' && Boolean(config.llm.apiKey);

const WHISPERS = ['whisper-large-v3', 'whisper-large-v3-turbo'];

/** `language`: null for whatever it is; "ur" makes Urdu of anything. */
async function whisper(audio: Uint8Array<ArrayBuffer>, { mime, names }: Clip, language: 'ur' | null): Promise<Transcript> {
  const llm = config.llm;
  const form = new FormData();
  form.append('file', new Blob([audio], { type: mime ?? 'audio/mp4' }), mime?.includes('webm') ? 'reply.webm' : 'reply.m4a');
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (language) form.append('language', language);
  const prompt = [(names ?? []).join(', ').slice(0, 250), URDU_WORDS].filter(Boolean).join(', ');
  form.append('prompt', prompt);
  let res: Response | null = null;
  let model = '';
  for (model of WHISPERS) {
    form.set('model', model);
    res = await fetchWithTimeout(`${llm.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${llm.apiKey}` },
      body: form,
    }, 15_000);
    if (res.ok) break;
    console.error(model, 'failed', res.status, (await res.text()).slice(0, 300));
    if (res.status !== 429 && res.status < 500) break; // it's the clip, not Whisper
  }
  if (!res?.ok) throw new HttpError(502, 'stt_failed', "Couldn't hear that clearly. Please say it again.");
  const out = await res.json() as { text?: string; language?: string; segments?: WhisperSegment[] };
  const segments = out.segments ?? [];
  // how sure it was, per segment (no words), to tune the silence test; and what is left of the day's clips
  const sure = segments.map((s) => `${(s.no_speech_prob ?? 0).toFixed(2)}/${(s.avg_logprob ?? 0).toFixed(2)}/${s.text.trim().split(/\s+/).length}w`).join(' ');
  console.log(model, sure, `left ${res.headers.get('x-ratelimit-remaining-requests') ?? '?'}/${res.headers.get('x-ratelimit-limit-requests') ?? '?'} clips a day`);
  const spoken = segments.length ? spokenText(segments) : (out.text ?? '').trim();
  const text = recites(spoken, prompt) ? '' : spoken;
  const kept = segments.filter((s) => text.includes(s.text.trim()));
  const confidence = kept.length ? Math.exp(kept.reduce((sum, s) => sum + (s.avg_logprob ?? 0), 0) / kept.length) : null;
  // it answers with names: "Urdu", "English"
  return { text, language: language ?? (out.language?.slice(0, 2).toLowerCase() || null), confidence };
}

const surer = (a: Transcript | null, b: Transcript | null): Transcript | null => {
  if (!a?.text || !b?.text) return a?.text ? a : b ?? a;
  return (b.confidence ?? 0) > (a.confidence ?? 0) ? b : a;
};

/** English or Urdu, whichever it is. Urdu is often taken for Hindi, and then heard once more. */
async function eitherLanguage(audio: Uint8Array<ArrayBuffer>, clip: Clip): Promise<Transcript> {
  const heard = await whisper(audio, clip, null);
  if (!heard.text || heard.language === 'ur' || (heard.language === 'en' && !clip.urdu)) return heard;
  const urdu = await whisper(audio, clip, 'ur');
  // a short "haan" of someone who speaks Urdu can sound like English
  return heard.language === 'en' ? surer(heard, urdu)! : urdu;
}

/**
 * One reply during a call, which can't wait long: AssemblyAI only listens when Whisper is busy.
 * Replies are often a single word, too short to tell the language, so the app's language counts.
 */
export async function transcribeQuick(audio: Uint8Array<ArrayBuffer>, clip: Clip = {}): Promise<Transcript> {
  if (hasWhisper()) {
    try {
      return await (clip.urdu ? whisper(audio, clip, 'ur') : eitherLanguage(audio, clip));
    } catch (err) {
      console.error('no Whisper, AssemblyAI listens:', (err as Error).message);
    }
  }
  return await transcribe(audio, clip.names ?? []);
}

/**
 * What someone said to the assistant, in either language whatever their app speaks. AssemblyAI
 * listens too when Whisper heard nothing or was unsure. `confidence` stays low when both were.
 */
export async function transcribeSpoken(audio: Uint8Array<ArrayBuffer>, clip: Clip = {}): Promise<Transcript> {
  let best: Transcript | null = null;
  if (hasWhisper()) {
    try {
      best = await eitherLanguage(audio, clip);
      if (best.text && (best.confidence ?? 0) >= LOW_CONFIDENCE) return best;
    } catch (err) {
      console.error('no Whisper, AssemblyAI listens:', (err as Error).message);
    }
  }
  try {
    return surer(best, await transcribe(audio, clip.names ?? []))!;
  } catch (err) {
    if (best?.text) return best;
    throw err;
  }
}
