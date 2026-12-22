// DeepWork API: one Supabase Edge Function for everything the app asks the server.
// Every user route verifies the Supabase Auth token and talks to the database with that same
// token, so Postgres row-level security decides what each user can touch.
//
//   GET    /health                      versions and which providers are configured
//   POST   /auth/sign-up | sign-in      this phone's own account → { session, jwt, user }
//   POST   /auth/token                  session → fresh one-hour token
//   POST   /auth/sign-out
//   GET    /state?from&to               profile, goals, commitments, reminders, blocks, streak
//   GET    /blocks?from&to&goal         blocks in a window
//   POST   /blocks/:id/:action          start | finish | skip | cancel | snooze | move | extend |
//                                       restore | alerts | note  (with `at` and `key` when it
//                                       was done on the phone before the server was reached)
//   GET    /blocks/:id/free-slots       free times to move a session to (with reasons)
//   GET    /free-slots?minutes&from&to  free starts on a 30-minute grid
//   POST   /focus/start                 deep work right now (for a goal, or on its own)
//   GET    /insights?days               what the last weeks looked like
//   PATCH  /profile                     settings
//   POST   /goals                       create (milestones + weekly rhythm)
//   POST   /goals/draft-plan            milestone draft for the New goal flow
//   PATCH  /goals/:id                   title, why, deadline, status
//   DELETE /goals/:id
//   PUT    /goals/:id/rule              weekly rhythm, reminder and call times
//   PUT    /goals/:id/milestones        replace the plan
//   GET    /goals/:id/sessions          recent sessions
//   PATCH  /milestones/:id              { done }
//   POST   /commitments/check           clash check for a commitment before saving
//   POST   /commitments                 create
//   PATCH  /commitments/:id             update
//   DELETE /commitments/:id
//   POST   /reminders                   "call me at 5", "every morning tell me my day"
//   PATCH  /reminders/:id
//   DELETE /reminders/:id
//   PUT    /alarms                      the alarms this phone has set (so the server can nudge it)
//   PUT    /phone                       what the phone says about its permissions and its last rings
//   POST   /devices  DELETE /devices    push token
//   GET    /export                      everything, as JSON
//   DELETE /account                     delete the account and all data
//   POST   /assistant/transcribe        audio → text (AssemblyAI)
//   POST   /assistant/plan              text → checked plan (LLM + clash checks)
//   POST   /assistant/answer            answer one of the plan's questions
//   POST   /assistant/apply             apply the chosen actions in one transaction
//   POST   /assistant/undo              undo within the window
//   GET|POST /assistant/speak           reply → speech (ElevenLabs)
//   POST   /assistant/eval              the 40-case eval (x-cron-secret only)
//   POST   /assistant/voice-check       speak → transcribe → plan → speak (x-cron-secret only)
//   POST   /call/turn                   one turn of a call: what they said → reply + change

import { config, loadSecrets, VERSION } from '../_shared/env.ts';
import { corsHeaders, errorResponse, HttpError, json, readJson } from '../_shared/http.ts';
import { type AuthUser, requireUser } from '../_shared/auth.ts';
import { Db } from '../_shared/db.ts';
import * as accounts from '../_shared/accounts.ts';
import type { AppState, Block } from '../_shared/state.ts';
import { occupies, regenerable } from '../_shared/state.ts';
import {
  addDays,
  addMinutes,
  daysBetween,
  hhmm,
  isValidTimeZone,
  localDate,
  localTime,
  localToUtc,
  minutesBetween,
  partOfDay,
  weekdayOf,
  WEEKDAYS_LONG,
} from '../_shared/time.ts';
import { transcribe, transcribeQuick } from '../_shared/assistant/stt.ts';
import {
  callContext,
  type CallLine,
  type CallReply,
  callReply,
  actionKey,
  askedMove,
  doneFrom,
  fallbackLine,
  holdRepeat,
  matchOffered,
  offeredFrom,
  pickFreeTimes,
  runCallAction,
} from '../_shared/assistant/call.ts';
import { speak } from '../_shared/assistant/tts.ts';
import {
  guessReplyLanguage,
  LOW_CONFIDENCE,
  planWithLlm,
  promptContext,
  sayAgainPlan,
} from '../_shared/assistant/planner.ts';
import { isAutoApplicable, MUTATING_TYPES, type ResolvedAction, resolvePlan } from '../_shared/assistant/resolve.ts';
import { type Plan, PlanSchema } from '../_shared/assistant/schema.ts';
import { draftPlan } from '../_shared/assistant/draft.ts';
import { runEval, runVoiceCheck, type VoicePhrase } from '../_shared/assistant/eval.ts';
import { hasCronSecret } from '../_shared/cron.ts';

type Params = Record<string, string>;
interface Ctx {
  req: Request;
  url: URL;
  params: Params;
}
type Handler = (ctx: Ctx) => Response | Promise<Response>;
interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

const routes: Route[] = [];
function route(method: string, path: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(
    '^' + path.replace(/:([a-z_]+)/g, (_, k) => {
      keys.push(k);
      return '([^/]+)';
    }) + '/?$',
  );
  routes.push({ method, pattern, keys, handler });
}

// ───────────────────────── helpers
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value: string | undefined, what = 'id'): string {
  if (!value || !UUID.test(value)) throw new HttpError(400, 'invalid', `That ${what} is not valid.`);
  return value;
}

function isoParam(url: URL, key: string, fallback: Date): string {
  const raw = url.searchParams.get(key);
  if (!raw) return fallback.toISOString();
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'invalid', `${key} is not a valid time.`);
  return d.toISOString();
}

function intParam(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  const n = raw === null ? fallback : Number(raw);
  if (!Number.isFinite(n)) throw new HttpError(400, 'invalid', `${key} must be a number.`);
  return Math.min(max, Math.max(min, Math.round(n)));
}

async function user(ctx: Ctx): Promise<{ me: AuthUser; db: Db }> {
  const me = await requireUser(ctx.req);
  return { me, db: new Db(me.token) };
}

function headerTimezone(req: Request): string | null {
  const tz = req.headers.get('x-timezone');
  return isValidTimeZone(tz) ? tz : null;
}

const DAY = 86_400_000;

/** app_state() over a window wide enough for the planner (yesterday … +16 days). */
async function loadState(ctx: Ctx, db: Db, me: AuthUser): Promise<AppState> {
  const now = Date.now();
  return await db.rpc<AppState>('app_state', {
    p_from: new Date(now - 8 * DAY).toISOString(),
    p_to: new Date(now + 16 * DAY).toISOString(),
    p_display_name: me.name ?? '',
    p_timezone: headerTimezone(ctx.req),
  });
}

// ───────────────────────── public
route('GET', '/health', () => {
  const llm = config.llm;
  return json({
    ok: true,
    version: VERSION,
    time: new Date().toISOString(),
    llm: { configured: Boolean(llm.apiKey), provider: llm.label, model: llm.model },
    speech_to_text: { configured: Boolean(config.assemblyAiKey), provider: 'AssemblyAI' },
    text_to_speech: { configured: Boolean(config.elevenLabs.apiKey), provider: 'ElevenLabs' },
    push: { configured: config.pushConfigured },
  });
});

// ───────────────────────── accounts (one per phone, made by the app itself)
function validEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new HttpError(400, 'invalid_email', 'That email address does not look right.');
  }
  return email;
}

function validPassword(value: unknown): string {
  const password = typeof value === 'string' ? value : '';
  if (password.length < 8) throw new HttpError(400, 'weak_password', 'Use at least 8 characters.');
  if (password.length > 72) throw new HttpError(400, 'weak_password', 'That password is too long.');
  return password;
}

function validSession(value: unknown): string {
  const session = typeof value === 'string' ? value.trim() : '';
  // anything else is a session from before the accounts moved here: the app signs in again
  if (!/^[\w.~-]{8,1024}$/.test(session)) throw new HttpError(401, 'signed_out', 'Please sign in again.');
  return session;
}

route('POST', '/auth/sign-up', async ({ req }) => {
  const body = await readJson<{ email?: unknown; password?: unknown; name?: unknown }>(req);
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
  return json(await accounts.signUp(validEmail(body.email), validPassword(body.password), name), 201);
});

route('POST', '/auth/sign-in', async ({ req }) => {
  const body = await readJson<{ email?: unknown; password?: unknown }>(req);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) throw new HttpError(400, 'invalid_credentials', 'Enter your password.');
  return json(await accounts.signIn(validEmail(body.email), password));
});

route('POST', '/auth/token', async ({ req }) => {
  const body = await readJson<{ session?: unknown }>(req);
  return json(await accounts.refreshSession(validSession(body.session)));
});

route('POST', '/auth/sign-out', async ({ req }) => {
  const body = await readJson<{ session?: unknown }>(req);
  if (typeof body.session === 'string' && body.session) await accounts.signOut(validSession(body.session));
  return json({ signed_out: true });
});

// ───────────────────────── state and blocks
route('GET', '/state', async (ctx) => {
  const { me, db } = await user(ctx);
  const now = Date.now();
  const state = await db.rpc<AppState>('app_state', {
    p_from: isoParam(ctx.url, 'from', new Date(now - 7 * DAY)),
    p_to: isoParam(ctx.url, 'to', new Date(now + 15 * DAY)),
    p_display_name: me.name ?? '',
    p_timezone: headerTimezone(ctx.req),
  });
  return json(state);
});

route('GET', '/blocks', async (ctx) => {
  const { db } = await user(ctx);
  const now = Date.now();
  const goal = ctx.url.searchParams.get('goal');
  return json(
    await db.rpc('list_blocks', {
      p_from: isoParam(ctx.url, 'from', new Date(now - 7 * DAY)),
      p_to: isoParam(ctx.url, 'to', new Date(now + 15 * DAY)),
      p_goal: goal ? uuid(goal, 'goal') : null,
    }),
  );
});

const BLOCK_ACTIONS = new Set([
  'start', 'finish', 'skip', 'cancel', 'snooze', 'move', 'extend', 'restore', 'alerts', 'note',
]);
route('POST', '/blocks/:id/:action', async (ctx) => {
  const { db } = await user(ctx);
  const action = ctx.params.action;
  if (!BLOCK_ACTIONS.has(action)) throw new HttpError(404, 'not_found', 'Unknown action.');
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const p: Record<string, unknown> = {};
  // done on the phone earlier, perhaps without internet: when, and its own id
  if (typeof body.at === 'string' && !Number.isNaN(new Date(body.at).getTime())) p.at = new Date(body.at).toISOString();
  if (typeof body.key === 'string' && body.key) p.key = body.key.slice(0, 120);
  if (action === 'finish') {
    if (body.minutes !== undefined) p.minutes = Number(body.minutes);
    if (body.rating !== undefined && body.rating !== null) p.rating = Math.min(5, Math.max(1, Math.round(Number(body.rating)) || 3));
  }
  if ((action === 'finish' || action === 'note') && (typeof body.note === 'string' || body.note === null)) p.note = body.note;
  if (action === 'skip' && typeof body.reason === 'string') p.reason = body.reason.slice(0, 280);
  if (action === 'snooze') p.minutes = Math.min(240, Math.max(1, Number(body.minutes ?? 10) || 10));
  if (action === 'extend') p.minutes = Math.min(240, Math.max(1, Number(body.minutes ?? 15) || 15));
  if (action === 'alerts') Object.assign(p, validAlerts(body));
  if (action === 'move') {
    if (typeof body.starts_at !== 'string' || Number.isNaN(new Date(body.starts_at).getTime())) {
      throw new HttpError(400, 'invalid', 'A new start time is needed.');
    }
    p.starts_at = new Date(body.starts_at).toISOString();
  }
  if (action === 'restore') {
    if (typeof body.status === 'string') p.status = body.status;
    if (typeof body.starts_at === 'string' && typeof body.ends_at === 'string') {
      p.period = `[${new Date(body.starts_at).toISOString()},${new Date(body.ends_at).toISOString()})`;
    }
  }
  return json(await db.rpc('block_action', { p_id: uuid(ctx.params.id, 'session'), p_action: action, p }));
});

// "Deep work, now": runs from this minute, for a goal or on its own.
route('POST', '/focus/start', async (ctx) => {
  const { me, db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  await db.rpc('ensure_profile', { p_display_name: me.name ?? '', p_timezone: headerTimezone(ctx.req) });
  return json(await db.rpc('start_focus', {
    p: {
      minutes: Math.min(480, Math.max(5, Math.round(Number(body.minutes ?? 60)) || 60)),
      ...(typeof body.goal_id === 'string' ? { goal_id: uuid(body.goal_id, 'goal') } : {}),
      ...(typeof body.title === 'string' ? { title: body.title.trim().slice(0, 80) } : {}),
    },
  }), 201);
});

route('GET', '/insights', async (ctx) => {
  const { db } = await user(ctx);
  return json(await db.rpc('my_insights', { p_days: intParam(ctx.url, 'days', 84, 7, 366) }));
});

// Move-a-missed-session sheet: the usual time first, then free evenings and days, each
// with a short reason ("Free after your class", "Evening is open", "Whole day is free").
route('GET', '/blocks/:id/free-slots', async (ctx) => {
  const { me, db } = await user(ctx);
  const id = uuid(ctx.params.id, 'session');
  const state = await loadState(ctx, db, me);
  const tz = state.profile.timezone;
  const block = state.blocks.find((b) => b.id === id);
  if (!block) throw new HttpError(404, 'not_found', 'Session not found.');
  const minutes = Math.round((new Date(block.ends_at).getTime() - new Date(block.starts_at).getTime()) / 60_000);
  const goal = state.goals.find((g) => g.id === block.goal_id);
  const usual = goal?.rule ? hhmm(goal.rule.start_time) : localTime(block.starts_at, tz);
  const days = intParam(ctx.url, 'days', 7, 1, 14);
  const now = new Date();
  const today = localDate(now, tz);

  const free = await db.rpc<{ starts_at: string; ends_at: string }[]>('free_slots', {
    p_duration_min: minutes,
    p_from: now.toISOString(),
    p_to: localToUtc(`${addDays(today, days)}T00:00`, tz).toISOString(),
    p_limit: 50,
    p_ignore: id,
    p_step_min: 30,
  });
  const others = state.blocks.filter((b) => occupies(b) && b.id !== id);
  const onDay = (date: string) => others.filter((b) => localDate(b.starts_at, tz) === date);

  const reason = (start: Date, end: Date): string => {
    const date = localDate(start, tz);
    const items = onDay(date);
    if (items.length === 0) return 'Whole day is free';
    const before = items
      .filter((b) => new Date(b.ends_at) <= start && start.getTime() - new Date(b.ends_at).getTime() <= 90 * 60_000)
      .sort((a, b) => b.ends_at.localeCompare(a.ends_at))[0];
    if (before) return `Free after ${before.kind === 'commitment' ? 'your ' : ''}${before.title}`;
    const part = partOfDay(localTime(start, tz));
    if (!items.some((b) => partOfDay(localTime(b.starts_at, tz)) === part)) {
      return `${part[0].toUpperCase()}${part.slice(1)} is open`;
    }
    return end.getTime() - start.getTime() > 0 ? 'Free' : '';
  };

  const out: { starts_at: string; ends_at: string; reason: string; taken?: { title: string } }[] = [];
  const seenDays = new Set<string>();
  for (let i = 0; i < days && out.length < 5; i++) {
    const date = addDays(today, i);
    const usualStart = localToUtc(`${date}T${usual}`, tz);
    const usualEnd = new Date(usualStart.getTime() + minutes * 60_000);
    const dayFree = free.filter((f) => localDate(f.starts_at, tz) === date);
    if (usualStart > now) {
      const clash = others.find((b) => new Date(b.starts_at) < usualEnd && usualStart < new Date(b.ends_at));
      if (clash && out.length === 0 && dayFree.length > 0) {
        out.push({
          starts_at: usualStart.toISOString(),
          ends_at: usualEnd.toISOString(),
          reason: `Already ${clash.title}`,
          taken: { title: clash.title },
        });
      } else if (!clash && dayFree.some((f) => new Date(f.starts_at).getTime() === usualStart.getTime())) {
        out.push({ starts_at: usualStart.toISOString(), ends_at: usualEnd.toISOString(), reason: reason(usualStart, usualEnd) });
        seenDays.add(date);
        continue;
      }
    }
    if (seenDays.has(date) || dayFree.length === 0) continue;
    // prefer an evening start, then the first free one
    const pick = dayFree.find((f) => {
      const t = localTime(f.starts_at, tz);
      return t >= '17:00' && t <= '21:00';
    }) ?? dayFree[0];
    out.push({ starts_at: pick.starts_at, ends_at: pick.ends_at, reason: reason(new Date(pick.starts_at), new Date(pick.ends_at)) });
    seenDays.add(date);
  }
  return json({ minutes, slots: out });
});

route('GET', '/free-slots', async (ctx) => {
  const { db } = await user(ctx);
  const now = Date.now();
  const ignore = ctx.url.searchParams.get('ignore');
  return json(
    await db.rpc('free_slots', {
      p_duration_min: intParam(ctx.url, 'minutes', 60, 5, 1440),
      p_from: isoParam(ctx.url, 'from', new Date(now)),
      p_to: isoParam(ctx.url, 'to', new Date(now + 7 * DAY)),
      p_limit: intParam(ctx.url, 'limit', 10, 1, 50),
      p_ignore: ignore ? uuid(ignore) : null,
      p_step_min: intParam(ctx.url, 'step', 30, 5, 120),
    }),
  );
});

// ───────────────────────── profile
const PROFILE_KEYS = [
  'display_name', 'timezone', 'language', 'quiet_start', 'quiet_end', 'briefing_at', 'theme',
  'notifications_enabled', 'hide_titles', 'speak_replies', 'assistant_auto_apply', 'onboarded',
  'default_lead_min', 'default_call_min', 'call_for', 'call_mode', 'daily_call_at', 'evening_at', 'weekly_target_min',
];
route('PATCH', '/profile', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const p = Object.fromEntries(Object.entries(body).filter(([k]) => PROFILE_KEYS.includes(k)));
  if (p.timezone !== undefined && !isValidTimeZone(String(p.timezone))) {
    throw new HttpError(400, 'invalid', 'Unknown time zone.');
  }
  return json(await db.rpc('update_profile', { p }));
});

// ───────────────────────── goals
/**
 * When to remind and call: minutes before (0: not at all), or null for the usual times from
 * the settings. A time left out stays as it is.
 */
function validAlerts(body: Record<string, unknown>): { lead_min?: number | null; call_lead_min?: number | null } {
  const one = (value: unknown, what: string): number | null => {
    if (value === null) return null;
    const n = Number(value);
    if (!(Number.isInteger(n) && n >= 0 && n <= 240)) throw new HttpError(400, 'invalid', `${what} are 0 to 240 minutes before.`);
    return n;
  };
  return {
    ...(body.lead_min !== undefined ? { lead_min: one(body.lead_min, 'Reminders') } : {}),
    ...(body.call_lead_min !== undefined ? { call_lead_min: one(body.call_lead_min, 'Calls') } : {}),
  };
}

function validRule(rule: unknown): Record<string, unknown> {
  const r = (rule ?? {}) as Record<string, unknown>;
  const weekdays = Array.isArray(r.weekdays) ? r.weekdays.map(Number).filter((d) => d >= 0 && d <= 6) : [];
  if (weekdays.length === 0) throw new HttpError(400, 'invalid', 'Pick at least one day.');
  if (typeof r.start_time !== 'string' || !/^\d{1,2}:\d{2}/.test(r.start_time)) {
    throw new HttpError(400, 'invalid', 'Pick a start time.');
  }
  const duration = Number(r.duration_min);
  if (!(duration >= 10 && duration <= 480)) throw new HttpError(400, 'invalid', 'Sessions are 10 minutes to 8 hours.');
  return { weekdays, start_time: hhmm(r.start_time), duration_min: duration, ...validAlerts(r) };
}

function validTitle(title: unknown, min = 3, max = 80): string {
  const t = typeof title === 'string' ? title.trim() : '';
  if (t.length < min || t.length > max) throw new HttpError(400, 'invalid', `The title needs ${min} to ${max} characters.`);
  return t;
}

function validDate(value: unknown, what: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, 'invalid', `${what} must be a date.`);
  }
  return value;
}

/** A goal's optional start date: sessions begin on it. Empty means right away. */
function validStart(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : validDate(value, 'The start date');
}

route('POST', '/goals', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const milestones = Array.isArray(body.milestones)
    ? body.milestones
      .map((m) => ({ title: String((m as { title?: unknown })?.title ?? '').trim().slice(0, 120) }))
      .filter((m) => m.title)
      .slice(0, 12)
    : [];
  const p = {
    title: validTitle(body.title),
    why: typeof body.why === 'string' ? body.why.trim().slice(0, 500) : null,
    start_date: validStart(body.start_date),
    deadline: validDate(body.deadline, 'The deadline'),
    milestones,
    rule: validRule(body.rule),
  };
  return json(await db.rpc('create_goal', { p }), 201);
});

route('POST', '/goals/draft-plan', async (ctx) => {
  const { me, db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const profile = await db.rpc<{ timezone: string }>('ensure_profile', {
    p_display_name: me.name ?? '',
    p_timezone: headerTimezone(ctx.req),
  });
  const tz = profile.timezone;
  const rule = body.rule ? validRule(body.rule) : { weekdays: [1, 3, 5], duration_min: 60 };
  return json(
    await draftPlan({
      title: validTitle(body.title),
      why: typeof body.why === 'string' ? body.why : null,
      start_date: validStart(body.start_date),
      deadline: validDate(body.deadline, 'The deadline'),
      weekdays: rule.weekdays as number[],
      duration_min: rule.duration_min as number,
      today: localDate(new Date(), tz),
    }),
  );
});

route('PATCH', '/goals/:id', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const p: Record<string, unknown> = {};
  if (body.title !== undefined) p.title = validTitle(body.title);
  if (body.why !== undefined) p.why = typeof body.why === 'string' ? body.why.trim().slice(0, 500) : null;
  if (body.start_date !== undefined) p.start_date = validStart(body.start_date);
  if (body.deadline !== undefined) p.deadline = validDate(body.deadline, 'The deadline');
  if (body.status !== undefined) {
    if (!['active', 'paused', 'done'].includes(String(body.status))) throw new HttpError(400, 'invalid', 'Unknown status.');
    p.status = body.status;
  }
  return json(await db.rpc('update_goal', { p_goal: uuid(ctx.params.id, 'goal'), p }));
});

route('DELETE', '/goals/:id', async (ctx) => {
  const { db } = await user(ctx);
  const out = await db.rpc('delete_goal', { p_goal: uuid(ctx.params.id, 'goal') });
  if (!out) throw new HttpError(404, 'not_found', 'Goal not found.');
  return json(out);
});

route('PUT', '/goals/:id/rule', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  return json(await db.rpc('update_rule', { p_goal: uuid(ctx.params.id, 'goal'), p: validRule(body) }));
});

route('PUT', '/goals/:id/milestones', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<{ milestones?: unknown }>(ctx.req);
  const items = (Array.isArray(body.milestones) ? body.milestones : [])
    .map((m) => m as { id?: unknown; title?: unknown; done?: unknown })
    .map((m) => ({
      ...(typeof m.id === 'string' && UUID.test(m.id) ? { id: m.id } : {}),
      title: String(m.title ?? '').trim().slice(0, 120),
      ...(typeof m.done === 'boolean' ? { done: m.done } : {}),
    }))
    .filter((m) => m.title)
    .slice(0, 20);
  return json(await db.rpc('replace_milestones', { p_goal: uuid(ctx.params.id, 'goal'), p_items: items }));
});

route('GET', '/goals/:id/sessions', async (ctx) => {
  const { db } = await user(ctx);
  return json(
    await db.rpc('recent_sessions', {
      p_goal: uuid(ctx.params.id, 'goal'),
      p_limit: intParam(ctx.url, 'limit', 10, 1, 50),
    }),
  );
});

route('PATCH', '/milestones/:id', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<{ done?: unknown }>(ctx.req);
  const out = await db.rpc('set_milestone_done', { p_id: uuid(ctx.params.id, 'milestone'), p_done: body.done === true });
  if (!out) throw new HttpError(404, 'not_found', 'Milestone not found.');
  return json(out);
});

// ───────────────────────── commitments
interface CommitmentInput {
  id?: string;
  title: string;
  weekdays: number[];
  start_time: string;
  duration_min: number;
  one_off_date: string | null;
  starts_on: string | null;
  note?: string | null;
  focus?: boolean;
  lead_min?: number | null;
  call_lead_min?: number | null;
}

function validCommitment(body: Record<string, unknown>, needTitle = true): CommitmentInput {
  const weekdays = Array.isArray(body.weekdays) ? [...new Set(body.weekdays.map(Number))].filter((d) => d >= 0 && d <= 6) : [];
  const oneOff = body.one_off_date ? validDate(body.one_off_date, 'The date') : null;
  if (!oneOff && weekdays.length === 0) throw new HttpError(400, 'invalid', 'Pick at least one day.');
  if (typeof body.start_time !== 'string' || !/^\d{1,2}:\d{2}/.test(body.start_time)) {
    throw new HttpError(400, 'invalid', 'Pick a start time.');
  }
  const duration = Number(body.duration_min);
  if (!(duration >= 5 && duration <= 1440)) throw new HttpError(400, 'invalid', 'Commitments are 5 minutes to 24 hours.');
  return {
    title: needTitle ? validTitle(body.title, 1, 80) : String(body.title ?? '').trim(),
    weekdays: oneOff ? [] : weekdays,
    start_time: hhmm(body.start_time),
    duration_min: duration,
    one_off_date: oneOff,
    starts_on: body.starts_on ? validDate(body.starts_on, 'The start date') : null,
    // left out by an older app: kept as they are
    ...(body.note !== undefined ? { note: typeof body.note === 'string' ? body.note.trim().slice(0, 280) : null } : {}),
    ...(typeof body.focus === 'boolean' ? { focus: body.focus } : {}),
    ...validAlerts(body),
  };
}

// Before saving: would any occurrence in the next 14 days overlap something?
route('POST', '/commitments/check', async (ctx) => {
  const { me, db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const c = validCommitment(body, false);
  const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : null;
  const ignoreGoal = typeof body.ignore_goal === 'string' && UUID.test(body.ignore_goal) ? body.ignore_goal : null;
  const profile = await db.rpc<{ timezone: string }>('ensure_profile', {
    p_display_name: me.name ?? '',
    p_timezone: headerTimezone(ctx.req),
  });
  const tz = profile.timezone;
  const now = new Date();
  const today = localDate(now, tz);
  const until = body.until ? validDate(body.until, 'The last day') : null;
  const slots: { starts_at: string; ends_at: string }[] = [];
  // the next 14 days, or up to a one-off further out (it is booked when saved)
  const days = c.one_off_date ? Math.min(400, Math.max(14, daysBetween(today, c.one_off_date) + 1)) : 14;
  // A goal's rhythm, like the generator, books nothing on a day that keeps one of its
  // sessions (moved, done or cancelled), so those days can't clash.
  const keptDays = new Set<string>();
  if (ignoreGoal) {
    const blocks = await db.rpc<Block[]>('list_blocks', {
      p_from: addMinutes(localToUtc(`${today}T00:00`, tz), -24 * 60).toISOString(),
      p_to: new Date(now.getTime() + (days + 1) * DAY).toISOString(),
      p_goal: ignoreGoal,
    });
    for (const b of blocks) if (b.slot_start && !regenerable(b, now)) keptDays.add(localDate(b.slot_start, tz));
  }
  for (let i = 0; i < days; i++) {
    const d = addDays(today, i);
    if (c.one_off_date ? d !== c.one_off_date : !c.weekdays.includes(weekdayOf(d))) continue;
    if (c.starts_on && d < c.starts_on) continue;
    if ((until && d > until) || keptDays.has(d)) continue;
    const start = localToUtc(`${d}T${c.start_time}`, tz);
    const end = new Date(start.getTime() + c.duration_min * 60_000);
    // like the generator: a rhythm books only sessions still to start, a commitment any not yet over
    if (ignoreGoal ? start > now : end > now) slots.push({ starts_at: start.toISOString(), ends_at: end.toISOString() });
  }
  const rows = slots.length
    ? await db.rpc<{ index: number; clash: Record<string, string> | null }[]>('check_slots', {
      p_slots: slots,
      p_ignore_commitment: id,
      p_ignore_goal: ignoreGoal,
    })
    : [];
  const clashes = rows
    .filter((r) => r.clash)
    .map((r) => {
      const clash = r.clash as Record<string, string>;
      const day = localDate(clash.starts_at, tz);
      return {
        ...slots[r.index],
        with: clash,
        message: `That time is taken. ${WEEKDAYS_LONG[weekdayOf(day)].slice(0, 3)} ` +
          `${localTime(clash.starts_at, tz)}–${localTime(clash.ends_at, tz)} is ${clash.title}.`,
      };
    });
  return json({ ok: clashes.length === 0, occurrences: slots.length, clashes });
});

route('POST', '/commitments', async (ctx) => {
  const { db } = await user(ctx);
  const c = validCommitment(await readJson(ctx.req));
  return json(await db.rpc('save_commitment', { p: c }), 201);
});

route('PATCH', '/commitments/:id', async (ctx) => {
  const { db } = await user(ctx);
  const c = validCommitment(await readJson(ctx.req));
  return json(await db.rpc('save_commitment', { p: { ...c, id: uuid(ctx.params.id, 'commitment') } }));
});

route('DELETE', '/commitments/:id', async (ctx) => {
  const { db } = await user(ctx);
  const out = await db.rpc('delete_commitment', { p_id: uuid(ctx.params.id, 'commitment') });
  if (!out) throw new HttpError(404, 'not_found', 'Commitment not found.');
  return json(out);
});

// ───────────────────────── reminders
function validReminder(body: Record<string, unknown>): Record<string, unknown> {
  const weekdays = Array.isArray(body.weekdays) ? [...new Set(body.weekdays.map(Number))].filter((d) => d >= 0 && d <= 6) : [];
  const date = body.on_date ? validDate(body.on_date, 'The date') : null;
  if (!date && weekdays.length === 0) throw new HttpError(400, 'invalid', 'Pick a date or at least one day.');
  if (typeof body.at_time !== 'string' || !/^\d{1,2}:\d{2}/.test(body.at_time)) throw new HttpError(400, 'invalid', 'Pick a time.');
  return {
    title: validTitle(body.title, 1, 80),
    about: body.about === 'schedule' ? 'schedule' : 'note',
    mode: body.mode === 'notify' ? 'notify' : 'call',
    at_time: hhmm(body.at_time),
    on_date: date,
    weekdays: date ? [] : weekdays,
    ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
  };
}

route('POST', '/reminders', async (ctx) => {
  const { me, db } = await user(ctx);
  const p = validReminder(await readJson(ctx.req));
  await db.rpc('ensure_profile', { p_display_name: me.name ?? '', p_timezone: headerTimezone(ctx.req) });
  return json(await db.rpc('save_reminder', { p }), 201);
});

route('PATCH', '/reminders/:id', async (ctx) => {
  const { db } = await user(ctx);
  const p = validReminder(await readJson(ctx.req));
  return json(await db.rpc('save_reminder', { p: { ...p, id: uuid(ctx.params.id, 'reminder') } }));
});

route('DELETE', '/reminders/:id', async (ctx) => {
  const { db } = await user(ctx);
  const out = await db.rpc('delete_reminder', { p_id: uuid(ctx.params.id, 'reminder') });
  if (!out) throw new HttpError(404, 'not_found', 'Reminder not found.');
  return json(out);
});

// ───────────────────────── the phone: its alarms, its own report, its push token
// The phone rings by itself, from alarms it sets on its own clock. It also sends the list
// here, and the server nudges it through Firebase when one is due: a second way to ring if
// the phone's battery saver dropped the alarm. Only ids and times, no titles.
route('PUT', '/alarms', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<{ alarms?: unknown }>(ctx.req);
  const alarms = (Array.isArray(body.alarms) ? body.alarms : [])
    .map((a) => a as { id?: unknown; kind?: unknown; at?: unknown })
    .filter((a) => typeof a.id === 'string' && a.id && typeof a.at === 'string' && !Number.isNaN(new Date(a.at).getTime()))
    .slice(0, 400)
    .map((a) => ({ id: String(a.id).slice(0, 120), kind: a.kind === 'call' ? 'call' : 'notify', at: new Date(String(a.at)).toISOString() }));
  return json(await db.rpc('sync_alarms', { p_alarms: alarms }));
});

route('PUT', '/phone', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : null);
  const checks = body.checks && typeof body.checks === 'object' && !Array.isArray(body.checks) ? body.checks : {};
  const log = Array.isArray(body.log) ? body.log.slice(-60) : [];
  if (JSON.stringify(checks).length > 8_000 || JSON.stringify(log).length > 24_000) {
    throw new HttpError(413, 'too_long', 'That report is too long.');
  }
  return json(await db.rpc('report_phone', {
    p: { app_version: text(body.app_version), model: text(body.model), os_version: text(body.os_version), checks, log },
  }));
});

route('POST', '/devices', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<{ token?: unknown; platform?: unknown }>(ctx.req);
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (token.length < 20 || token.length > 4096) throw new HttpError(400, 'invalid', 'That device token is not valid.');
  const platform = body.platform === 'ios' ? 'ios' : 'android';
  const result = await db.rpc<Record<string, unknown>>('register_device', { p_token: token, p_platform: platform });
  // `push: true` made app 1.3.1 and older leave every reminder to the server. The phone
  // always sets its own now.
  return json({ ...result, push: false });
});

route('DELETE', '/devices', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<{ token?: unknown }>(ctx.req);
  if (typeof body.token !== 'string') throw new HttpError(400, 'invalid', 'A device token is needed.');
  return json((await db.rpc('unregister_device', { p_token: body.token })) ?? { removed: false });
});

route('GET', '/export', async (ctx) => {
  const { db } = await user(ctx);
  const data = await db.rpc('export_my_data');
  return json(data, 200, { 'Content-Disposition': 'attachment; filename="deepwork-export.json"' });
});

route('DELETE', '/account', async (ctx) => {
  const { db } = await user(ctx);
  return json(await db.rpc('delete_my_account'));
});

// ───────────────────────── assistant
const TIME_WORDS = [
  'baje', 'kal', 'aaj', 'parson', 'subah', 'shaam', 'dopahar', 'raat', 'sawa', 'sarhe', 'paune', 'ghanta',
  'itwaar', 'peer', 'mangal', 'budh', 'jumeraat', 'juma', 'hafta', 'har', 'cancel kar do', 'shift kar do',
  'add kar do', 'hata do', 'DeepWork',
];

route('POST', '/assistant/transcribe', async (ctx) => {
  const { db } = await user(ctx);
  const type = ctx.req.headers.get('content-type') ?? '';
  let audio: Uint8Array<ArrayBuffer>;
  if (type.startsWith('multipart/form-data')) {
    const form = await ctx.req.formData();
    const file = form.get('audio') ?? form.get('file');
    if (!(file instanceof File)) throw new HttpError(400, 'invalid', 'Send the recording as "audio".');
    audio = new Uint8Array(await file.arrayBuffer());
  } else {
    audio = new Uint8Array(await ctx.req.arrayBuffer());
  }
  if (audio.byteLength < 1000) throw new HttpError(400, 'too_short', 'That recording is too short. Hold to talk a little longer.');
  if (audio.byteLength > 8 * 1024 * 1024) throw new HttpError(413, 'too_long', 'Recordings can be up to 60 seconds.');

  const [goals, commitments] = await Promise.all([
    db.select<{ title: string }>('goals', 'select=title&status=neq.done'),
    db.select<{ title: string }>('commitments', 'select=title'),
  ]);
  const keyterms = [...new Set([...goals, ...commitments].map((x) => x.title).concat(TIME_WORDS))];
  const t = await transcribe(audio, keyterms);
  return json(t);
});

interface RunRow {
  id: string;
  transcript: string;
  language: string | null;
  plan: Plan & { meta?: unknown };
  checks: ResolvedAction[];
  applied_at: string | null;
}

function planResponse(run: { id: string; transcript: string }, plan: Plan, actions: ResolvedAction[], extra = {}) {
  const changes = actions.filter((a) => MUTATING_TYPES.includes(a.type));
  return {
    run_id: run.id,
    transcript: run.transcript,
    reply_language: plan.reply_language,
    reply_text: plan.reply_text,
    reply_tts: plan.reply_tts,
    actions,
    ready: changes.filter((a) => a.status === 'ok').length,
    ...extra,
  };
}

async function maybeAutoApply(db: Db, state: AppState, runId: string, actions: ResolvedAction[]) {
  if (!state.profile.assistant_auto_apply || !isAutoApplicable(actions)) return { auto_applied: false };
  try {
    const applied = await db.rpc('assistant_apply', {
      p_run: runId,
      p_indexes: actions.filter((a) => a.status === 'ok').map((a) => a.index),
    });
    return { auto_applied: true, applied };
  } catch (err) {
    // the review screen still lets them apply by hand
    console.warn('auto-apply failed', (err as Error).message);
    return { auto_applied: false };
  }
}

route('POST', '/assistant/plan', async (ctx) => {
  const { me, db } = await user(ctx);
  const body = await readJson<{ text?: unknown; confidence?: unknown; language?: unknown }>(ctx.req);
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 1000) : '';
  if (!text) throw new HttpError(400, 'invalid', 'Say or type what to change.');
  const confidence = typeof body.confidence === 'number' ? body.confidence : null;
  const spoken = typeof body.language === 'string' ? body.language : null;

  const state = await loadState(ctx, db, me);
  const tz = state.profile.timezone;
  const now = new Date();

  let plan: Plan;
  let meta: Record<string, unknown> = {};
  if (confidence !== null && confidence < LOW_CONFIDENCE) {
    plan = sayAgainPlan(spoken === 'ur' ? 'ur-Latn' : guessReplyLanguage(text));
    meta = { low_confidence: confidence };
  } else {
    const result = await planWithLlm(
      text,
      promptContext({
      tz, now, goals: state.goals, commitments: state.commitments, blocks: state.blocks,
      romanUrdu: state.profile.language === 'ur-Latn',
    }),
    );
    plan = result.plan;
    meta = { model: result.model, attempts: result.attempts };
  }

  const actions = await resolvePlan(plan, { state, tz, now }, db);
  const run = await db.insert<{ id: string; transcript: string }>('assistant_runs', {
    transcript: text.slice(0, 2000),
    language: spoken,
    plan: { ...plan, meta },
    checks: actions,
  });
  const auto = await maybeAutoApply(db, state, run.id, actions);
  return json(planResponse(run, plan, actions, auto));
});

// Answer one question card ("Cloud lab on Friday. What time?" → "18:00"), or give a new
// time for a card that clashed. Only that card is planned again; the rest of the plan
// stays, and everything is re-checked.
route('POST', '/assistant/answer', async (ctx) => {
  const { me, db } = await user(ctx);
  const body = await readJson<{ run_id?: unknown; index?: unknown; answer?: unknown }>(ctx.req);
  const runId = uuid(typeof body.run_id === 'string' ? body.run_id : undefined, 'assistant run');
  const index = Number(body.index);
  const answer = typeof body.answer === 'string' ? body.answer.trim().slice(0, 200) : '';
  if (!answer) throw new HttpError(400, 'invalid', 'Pick or say an answer.');

  const [rows, state] = await Promise.all([
    db.select<RunRow>('assistant_runs', `id=eq.${runId}&select=id,transcript,language,plan,checks,applied_at`),
    loadState(ctx, db, me),
  ]);
  const run = rows[0];
  if (!run) throw new HttpError(404, 'not_found', 'That request has expired. Please ask again.');
  if (run.applied_at) throw new HttpError(409, 'conflict', 'These changes were already applied.');
  const original = PlanSchema.parse({ ...run.plan, actions: run.plan.actions });
  const card = run.checks[index];
  if (!card || (card.status !== 'needs_answer' && card.status !== 'clash')) {
    throw new HttpError(400, 'invalid', 'That question was already answered.');
  }

  const tz = state.profile.timezone;
  const now = new Date();
  const { plan: answerPlan } = await planWithLlm(
    (card.status === 'clash'
      ? `"${card.summary}" clashes with ${card.clash?.title ?? 'something'}. Instead: ${answer}\n`
      : `About "${card.question ?? card.summary}": ${answer}\n`) +
      'Return the plan with ONLY the action(s) that this answer settles. Do not repeat the other changes.',
    promptContext({
      tz, now, goals: state.goals, commitments: state.commitments, blocks: state.blocks,
      romanUrdu: state.profile.language === 'ur-Latn',
    }),
    [
      { role: 'user', content: run.transcript },
      { role: 'assistant', content: JSON.stringify({ ...original, actions: original.actions }) },
    ],
  );

  // splice the answer's actions in place of the question, dropping repeats of other cards
  const key = (a: Plan['actions'][number]) =>
    [a.type, a.goal_id, a.session_id, a.commitment_id, a.start_local, a.title?.toLowerCase()].join('|');
  const others = new Set(original.actions.filter((_, i) => i !== index).map(key));
  const fresh = answerPlan.actions.filter((a) => a.type !== 'none' && !others.has(key(a)));
  const actionsIn = [
    ...original.actions.slice(0, index),
    ...(fresh.length ? fresh : [original.actions[index]]),
    ...original.actions.slice(index + 1),
  ].slice(0, 8);
  const plan: Plan = {
    ...original,
    reply_text: answerPlan.reply_text || original.reply_text,
    reply_tts: answerPlan.reply_tts || original.reply_tts,
    actions: actionsIn,
  };
  const actions = await resolvePlan(plan, { state, tz, now }, db);
  const transcript = `${run.transcript}\n${answer}`.slice(0, 2000);
  await db.update('assistant_runs', `id=eq.${runId}`, { plan, checks: actions, transcript });
  return json(planResponse({ id: runId, transcript }, plan, actions));
});

route('POST', '/assistant/apply', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<{ run_id?: unknown; indexes?: unknown }>(ctx.req);
  const runId = uuid(typeof body.run_id === 'string' ? body.run_id : undefined, 'assistant run');
  const indexes = Array.isArray(body.indexes) ? body.indexes.map(Number).filter((n) => Number.isInteger(n) && n >= 0) : [];
  if (indexes.length === 0) throw new HttpError(400, 'invalid', 'Pick at least one change.');
  return json(await db.rpc('assistant_apply', { p_run: runId, p_indexes: indexes }));
});

route('POST', '/assistant/undo', async (ctx) => {
  const { db } = await user(ctx);
  const body = await readJson<{ run_id?: unknown }>(ctx.req);
  const runId = uuid(typeof body.run_id === 'string' ? body.run_id : undefined, 'assistant run');
  return json(await db.rpc('assistant_undo', { p_run: runId }));
});

// ───────────────────────── reminder call
// One turn of the call the phone rings with when a session's reminder went unanswered:
// what they said (a recorded clip, or text) → the agent's reply, and the change it made.
// The first turn has nothing said yet: the agent opens the call. The app keeps the
// conversation and sends it back every turn.

function callHistory(value: unknown): CallLine[] {
  return (Array.isArray(value) ? value : [])
    .map((l) => l as { who?: unknown; text?: unknown })
    .filter((l) => (l.who === 'agent' || l.who === 'user') && typeof l.text === 'string' && l.text.trim())
    .slice(-16)
    .map((l) => ({ who: l.who as CallLine['who'], text: String(l.text).trim().slice(0, 400) }));
}

route('POST', '/call/turn', async (ctx) => {
  const { me, db } = await user(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const blockId = uuid(typeof body.block_id === 'string' ? body.block_id : undefined, 'session');
  const state = await loadState(ctx, db, me);
  const block = state.blocks.find((b) => b.id === blockId && b.kind === 'session');
  if (!block) throw new HttpError(404, 'not_found', 'That session is no longer on your calendar.');
  const romanUrdu = state.profile.language === 'ur-Latn';
  const language = romanUrdu ? 'ur-Latn' : 'en';
  const now = new Date();
  const history = callHistory(body.history);

  let said = typeof body.said === 'string' ? body.said.trim().slice(0, 500) : '';
  if (!said && typeof body.audio === 'string' && body.audio) {
    if (body.audio.length > 8_000_000) throw new HttpError(413, 'too_long', 'That was too long to send.');
    const audio = Uint8Array.from(atob(body.audio), (ch) => ch.charCodeAt(0));
    const t = await transcribeQuick(audio, {
      mime: typeof body.mime === 'string' ? body.mime : 'audio/mp4',
      urdu: romanUrdu,
      keyterms: state.goals.map((g) => g.title),
    });
    said = t.text.trim();
    // nothing that sounded like words: the app asks again or hangs up
    if (!said) return json({ heard: '', silent: true, pending: null });
  }

  const length = minutesBetween(block.starts_at, block.ends_at);
  const free = await db
    .rpc<{ starts_at: string }[]>('free_slots', {
      p_duration_min: length,
      p_from: now.toISOString(),
      p_to: new Date(now.getTime() + 36 * 3_600_000).toISOString(),
      p_limit: 150,
      p_ignore: block.id,
      p_step_min: 15,
    })
    .catch(() => []);
  // times offered on the last turn: the app keeps the call's pending state and sends it back
  const offered = offeredFrom(body.pending);
  const done = doneFrom(body.pending); // what this call already changed
  const context = callContext(state, block, now, pickFreeTimes(free.map((f) => f.starts_at), block), offered);

  let reply: CallReply;
  let checked = false; // the agent didn't move it, so the app is checking the time they asked for
  try {
    reply = await callReply(context, history, said || null);
    reply = { ...reply, action: holdRepeat(matchOffered(reply.action, offered, said || null), done, said || null) };
    const asked = askedMove(reply, offered, said || null);
    if (asked) {
      reply = { ...reply, action: asked };
      checked = true;
    }
  } catch (err) {
    if (err instanceof HttpError && (err.code === 'ai_not_configured' || err.code === 'ai_auth')) throw err;
    const line = fallbackLine(romanUrdu);
    return json({ heard: said, reply: { text: line.text, voice: line.voice, language }, changed: false, pending: null, end_call: true });
  }
  let outcome = await runCallAction(reply.action, { db, state, block, now });
  const offeredNext = outcome.offered ?? [];
  if (checked && outcome.changed) {
    // the time they asked for was free after all: say it's done, not what the agent thought
    const moved = reply.action;
    try {
      const said2 = await callReply(
        context,
        history,
        said || null,
        `Note: they asked for ${moved.date} ${moved.time}; that time was free, so the session HAS been moved there. Say in a few words that it is done (action none).`,
      );
      reply = { ...said2, action: moved };
    } catch {
      const line = romanUrdu ? 'Theek hai, session wahan kar diya.' : "Done, I've moved the session there.";
      reply = { ...reply, reply: line, reply_voice: romanUrdu ? 'ٹھیک ہے، سیشن وہاں کر دیا۔' : line };
    }
  }
  if (!outcome.ok && outcome.problem) {
    // Tell the agent what went wrong: it explains, or picks something that works.
    const failed = reply.action.type;
    try {
      reply = await callReply(
        context,
        history,
        said || null,
        `Note: your action "${failed}" was NOT done, and it can't be done like that: ${outcome.problem}. Don't offer that again. In one or two short sentences say why and suggest one option that works (a free time, if there is one), then wait for their answer: action "none", end_call false. Only if they already chose something else that works, do that instead.`,
      );
      if (reply.action.type === 'none') {
        // they have a question to answer now: stay on the line
        reply = { ...reply, end_call: false };
        outcome = { ...outcome, ok: true };
      } else {
        outcome = await runCallAction(reply.action, { db, state, block, now });
      }
    } catch {
      // keep the first reply's problem
    }
    if (!outcome.ok) {
      reply = {
        ...reply,
        action: { ...reply.action, type: 'none' },
        end_call: false,
        reply: romanUrdu ? 'Maaf kijiye, yeh nahi ho saka. Koi aur time bataiye?' : "Sorry, I couldn't do that. Another time?",
        reply_voice: romanUrdu ? 'معاف کیجیے، یہ نہیں ہو سکا۔ کوئی اور ٹائم بتائیے؟' : "Sorry, I couldn't do that. Another time?",
      };
    }
  }
  const line = outcome.say ?? { text: reply.reply, voice: reply.reply_voice || reply.reply };
  return json({
    heard: reply.heard || said,
    reply: { text: line.text, voice: line.voice, language },
    action: {
      type: reply.action.type,
      ok: outcome.ok,
      minutes: reply.action.minutes ?? null,
      date: reply.action.date ?? null,
      time: reply.action.time ?? null,
    },
    changed: outcome.changed,
    // kept by the app until the next turn: the free times just offered (so a bare "aath
    // baje" means one of them) and what this call already changed (so "theek hai" doesn't
    // change it again)
    pending: pendingNext(outcome.changed ? [] : offeredNext, outcome.changed ? actionKey(reply.action) : null, done),
    end_call: reply.end_call,
  });
});

function pendingNext(offered: string[], doneNow: string | null, done: string[]) {
  const all = doneNow ? [...done, doneNow] : done;
  return offered.length || all.length ? { run_id: '', summary: '', offered, done: all } : null;
}

async function speakRoute(ctx: Ctx, text: string, language: string): Promise<Response> {
  await requireUser(ctx.req);
  const clean = text.trim();
  if (!clean) throw new HttpError(400, 'invalid', 'Nothing to say.');
  const out = await speak(clean, language);
  if (ctx.url.searchParams.get('format') === 'json') return json({ audio: out.audio, mime: out.mime });
  return new Response(out.bytes, {
    headers: { 'Content-Type': out.mime, 'Cache-Control': 'private, max-age=600', ...corsHeaders },
  });
}

route('GET', '/assistant/speak', (ctx) =>
  speakRoute(ctx, ctx.url.searchParams.get('text') ?? '', ctx.url.searchParams.get('lang') ?? 'en'));
route('POST', '/assistant/speak', async (ctx) => {
  const body = await readJson<{ text?: unknown; language?: unknown }>(ctx.req);
  return speakRoute(ctx, typeof body.text === 'string' ? body.text : '', typeof body.language === 'string' ? body.language : 'en');
});

// The eval runs real model calls, so only the project's own cron secret may start it.
route('POST', '/assistant/eval', async (ctx) => {
  if (!(await hasCronSecret(ctx.req))) throw new HttpError(401, 'unauthorized', 'Not allowed.');
  const body = await readJson<{ cases?: unknown }>(ctx.req);
  const cases = Array.isArray(body.cases) ? body.cases.map(Number).filter((n) => n >= 1 && n <= 40) : undefined;
  const out = await runEval(cases);
  return json({ ...out, provider: config.llm.label, model: config.llm.model });
});

// The voice path end to end with the real providers (spends credits, so cron secret only).
route('POST', '/assistant/voice-check', async (ctx) => {
  if (!(await hasCronSecret(ctx.req))) throw new HttpError(401, 'unauthorized', 'Not allowed.');
  const body = await readJson<{ phrases?: VoicePhrase[] }>(ctx.req);
  const phrases = Array.isArray(body.phrases) && body.phrases.length ? body.phrases.slice(0, 4) : undefined;
  return json({ results: await runVoiceCheck(phrases), provider: config.llm.label, model: config.llm.model });
});

// ───────────────────────── server
function stripPrefix(pathname: string): string {
  // /functions/v1/api/x (local) or /api/x (hosted) → /x
  const p = pathname.replace(/^\/functions\/v1/, '').replace(/^\/api(?=\/|$)/, '');
  return p === '' ? '/' : p;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  const url = new URL(req.url);
  const path = stripPrefix(url.pathname);
  try {
    await loadSecrets();
    let pathMatched = false;
    for (const r of routes) {
      const m = r.pattern.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== req.method) continue;
      const params: Params = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      return await r.handler({ req, url, params });
    }
    if (pathMatched) throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
    throw new HttpError(404, 'not_found', 'Not found.');
  } catch (err) {
    return errorResponse(err);
  }
});
