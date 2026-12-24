// Runtime configuration for the Edge Functions.
//
// The secret values are LLM_API_KEY, ASSEMBLYAI_API_KEY, ELEVENLABS_API_KEY and
// FCM_SERVICE_ACCOUNT_JSON. Each comes from the project's Edge Function secrets or, when it
// isn't set there, from the project's Vault (read with the service-role key through
// public.dw_secrets()). Everything else is public and has a default, so the functions work
// as soon as they are deployed.

// Env name → Vault secret name.
const VAULT_NAMES: Record<string, string> = {
  LLM_API_KEY: 'llm_api_key',
  ASSEMBLYAI_API_KEY: 'assemblyai_api_key',
  ELEVENLABS_API_KEY: 'elevenlabs_api_key',
  FCM_SERVICE_ACCOUNT_JSON: 'fcm_service_account',
};
let vault: Record<string, string> | undefined;
let vaultNextCheck = 0;
let reading: Promise<void> | undefined;

const env = (key: string): string | undefined => {
  const value = Deno.env.get(key)?.trim() || (VAULT_NAMES[key] ? vault?.[VAULT_NAMES[key]]?.trim() : undefined);
  return value ? value : undefined;
};

/**
 * Keeps a copy of the secrets in the Vault, read again every 5 minutes, or 30 s after a read that
 * failed. On a server that has just started every request waits for the first copy, also those
 * that come while it is on its way: without it the assistant says that it is not set up.
 */
export async function loadSecrets(): Promise<void> {
  if (Date.now() < vaultNextCheck) return;
  reading ??= readVault().finally(() => (reading = undefined));
  if (!vault) await reading;
}

async function readVault(): Promise<void> {
  const url = config.supabaseUrl;
  const key = config.supabaseServiceKey;
  if (vault) vaultNextCheck = Date.now() + 30_000;
  if (!url || !key) return;
  try {
    const res = await fetch(`${url}/rest/v1/rpc/dw_secrets`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      console.error('could not read secrets from Vault', res.status);
      await res.body?.cancel();
      return;
    }
    const data = await res.json();
    if (data && typeof data === 'object') vault = data as Record<string, string>;
    vaultNextCheck = Date.now() + 5 * 60_000;
  } catch (err) {
    console.error('could not read secrets from Vault', (err as Error).name);
  }
}

export type LlmProvider = 'groq' | 'xai';

function llmProvider(): LlmProvider {
  const explicit = env('LLM_PROVIDER')?.toLowerCase();
  if (explicit === 'groq' || explicit === 'xai') return explicit;
  // A gsk_ key is Groq (groq.com); xai- is xAI Grok.
  return env('LLM_API_KEY')?.startsWith('xai-') ? 'xai' : 'groq';
}

const LLM_DEFAULTS: Record<LlmProvider, { baseUrl: string; model: string; label: string }> = {
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', label: 'Groq' },
  xai: { baseUrl: 'https://api.x.ai/v1', model: 'grok-4-fast-non-reasoning', label: 'Grok' },
};

export const config = {
  get llm() {
    const provider = llmProvider();
    const d = LLM_DEFAULTS[provider];
    return {
      provider,
      label: d.label,
      apiKey: env('LLM_API_KEY'),
      baseUrl: (env('LLM_BASE_URL') ?? d.baseUrl).replace(/\/+$/, ''),
      model: env('LLM_MODEL') ?? d.model,
      // Nobody waits out a rate limit: these have limits of their own and answer instead, the best
      // first. The last one does the small jobs, so that the others have room.
      standIns: (env('LLM_FALLBACK_MODEL') ?? (provider === 'groq' ? 'qwen/qwen3.8-27b,openai/gpt-oss-20b' : ''))
        .split(',').map((m) => m.trim()).filter(Boolean),
      reasoningEffort: env('LLM_REASONING_EFFORT') ?? 'medium',
    };
  },

  get assemblyAiKey() {
    return env('ASSEMBLYAI_API_KEY');
  },

  get elevenLabs() {
    return {
      apiKey: env('ELEVENLABS_API_KEY'),
      // eleven_v3 lists Urdu among its languages; Flash v2.5 is faster for English.
      modelUrdu: env('ELEVENLABS_MODEL_ID') ?? 'eleven_v3',
      modelEnglish: env('ELEVENLABS_MODEL_ID') ?? 'eleven_flash_v2_5',
      // A premade multilingual voice available on every account.
      voiceId: env('ELEVENLABS_VOICE_ID') ?? 'JBFqnCBsd6RMkjVDRZzb',
    };
  },

  get fcm() {
    const serviceAccountJson = env('FCM_SERVICE_ACCOUNT_JSON');
    let projectId = env('FCM_PROJECT_ID');
    if (!projectId && serviceAccountJson) {
      try {
        projectId = (JSON.parse(serviceAccountJson) as { project_id?: string }).project_id;
      } catch {
        projectId = undefined;
      }
    }
    return { projectId, serviceAccountJson };
  },

  /** Nudging a phone when one of its alarms is due needs the Firebase service account. */
  get pushConfigured(): boolean {
    const fcm = this.fcm;
    return Boolean(fcm.projectId && fcm.serviceAccountJson);
  },

  // Set by Supabase itself for every Edge Function. Newer projects hand out their keys as
  // JSON maps instead of the two legacy ones.
  supabaseUrl: env('SUPABASE_URL')?.replace(/\/+$/, ''),
  get supabaseServiceKey(): string | undefined {
    return env('SUPABASE_SERVICE_ROLE_KEY') ?? firstKey('SUPABASE_SECRET_KEYS');
  },
  /** The project's public key: it only opens the door, row-level security does the rest. */
  get supabaseAnonKey(): string | undefined {
    return env('SUPABASE_ANON_KEY') ?? firstKey('SUPABASE_PUBLISHABLE_KEYS');
  },
};

function firstKey(name: string): string | undefined {
  try {
    const keys = JSON.parse(env(name) ?? '{}') as Record<string, string>;
    return keys.default ?? Object.values(keys)[0];
  } catch {
    return undefined;
  }
}

export const VERSION = '2.0.0';
