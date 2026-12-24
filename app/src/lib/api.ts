// Typed calls to the DeepWork API. Every call carries a fresh JWT; a 401 refreshes the
// token once and retries.

import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import type { BlockAction } from './actions';
import { getToken } from './auth';
import { ApiError, call, within, type CallOptions } from './http';
import type {
  AppState,
  ApplyResult,
  AssistantPlan,
  Block,
  CallTurn,
  CallTurnInput,
  CommitmentCheck,
  DraftPlan,
  FreeSlot,
  GenConflict,
  Health,
  Insights,
  Milestone,
  Profile,
  Reminder,
  Transcript,
} from './types';

async function authed<T>(method: string, path: string, opts: Omit<CallOptions, 'token'> = {}): Promise<T> {
  try {
    return await call<T>(method, path, { ...opts, token: await getToken() });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && err.code !== 'signed_out') {
      return await call<T>(method, path, { ...opts, token: await getToken(true) });
    }
    throw err;
  }
}

const DAY = 86_400_000;

/** What the phone keeps, so last week, this week and the next one are complete also without internet. */
export const savedDays = (now: Date) => ({ from: new Date(now.getTime() - 14 * DAY), to: new Date(now.getTime() + 15 * DAY) });

/** Minutes before (0: none); null means the usual time from Settings, left out keeps it. */
export interface AlertsInput {
  lead_min?: number | null;
  call_lead_min?: number | null;
}

export interface RuleInput extends AlertsInput {
  weekdays: number[];
  start_time: string;
  duration_min: number;
}

export interface CommitmentInput extends AlertsInput {
  title: string;
  weekdays: number[];
  start_time: string;
  duration_min: number;
  one_off_date?: string | null;
  starts_on?: string | null;
  note?: string | null;
  /** Deep work with a timer, without a goal. */
  focus?: boolean;
}

export interface ReminderInput {
  title: string;
  about: Reminder['about'];
  mode: Reminder['mode'];
  at_time: string;
  /** Once on this day, or weekly on `weekdays`. */
  on_date?: string | null;
  weekdays?: number[];
  /** Minutes before its time (null: the usual ones). */
  lead_min?: number | null;
  call_lead_min?: number | null;
  enabled?: boolean;
}

/** A recording as base64: a file on the phone, a blob: URL in a browser. */
export async function clipBase64(uri: string): Promise<string> {
  if (Platform.OS !== 'web') return await new File(uri).base64();
  const blob = await (await fetch(uri)).blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export const api = {
  health: () => call<Health>('GET', '/health'),

  state: ({ from, to } = savedDays(new Date())) =>
    authed<AppState>('GET', '/state', { query: { from: from.toISOString(), to: to.toISOString() } }),

  blocks: (from: Date, to: Date, goal?: string) =>
    authed<Block[]>('GET', '/blocks', { query: { from: from.toISOString(), to: to.toISOString(), goal } }),

  /** Used by the outbox only: screens call act() in lib/sync.ts, which also works offline. */
  blockAction: (id: string, action: BlockAction, body: Record<string, unknown> = {}) =>
    authed<Block>('POST', `/blocks/${id}/${action}`, { body }),

  /** Deep work from this minute, for a goal or on its own. */
  startFocus: (input: { minutes: number; goal_id?: string; title?: string }) =>
    authed<Block>('POST', '/focus/start', { body: input }),

  insights: (days: number) => authed<Insights>('GET', '/insights', { query: { days } }),

  freeSlotsFor: (id: string, days = 7) =>
    authed<{ minutes: number; slots: FreeSlot[] }>('GET', `/blocks/${id}/free-slots`, { query: { days } }),

  freeSlotsForGoal: (goalId: string, minutes: number) =>
    authed<{ minutes: number; slots: FreeSlot[] }>('GET', `/goals/${goalId}/free-slots`, { query: { minutes } }),

  addSession: (goalId: string, input: { starts_at: string; minutes: number }) =>
    authed<Block>('POST', `/goals/${goalId}/sessions`, { body: input }),

  updateProfile: (patch: Partial<Profile> & { onboarded?: boolean }) =>
    authed<Profile>('PATCH', '/profile', { body: patch }),

  draftPlan: (input: { title: string; why?: string; start_date?: string | null; deadline: string; rule?: Partial<RuleInput> }) =>
    authed<DraftPlan>('POST', '/goals/draft-plan', { body: input, timeoutMs: 45_000 }),

  createGoal: (input: {
    title: string;
    why?: string;
    start_date?: string | null;
    deadline: string;
    milestones: { title: string }[];
    rule: RuleInput;
  }) =>
    authed<{ goal_id: string; conflicts: GenConflict[] }>('POST', '/goals', { body: input }),

  updateGoal: (id: string, patch: { title?: string; why?: string | null; start_date?: string | null; deadline?: string; status?: string }) =>
    authed<{ goal_id: string; conflicts: GenConflict[] }>('PATCH', `/goals/${id}`, { body: patch }),

  deleteGoal: (id: string) => authed('DELETE', `/goals/${id}`),

  updateRule: (id: string, rule: RuleInput) =>
    authed<{ goal_id: string; conflicts: GenConflict[] }>('PUT', `/goals/${id}/rule`, { body: rule }),

  replaceMilestones: (id: string, milestones: { id?: string; title: string; done?: boolean }[]) =>
    authed<Milestone[]>('PUT', `/goals/${id}/milestones`, { body: { milestones } }),

  setMilestoneDone: (id: string, done: boolean) => authed('PATCH', `/milestones/${id}`, { body: { done } }),

  recentSessions: (goalId: string, limit = 10) =>
    authed<Block[]>('GET', `/goals/${goalId}/sessions`, { query: { limit } }),

  /**
   * `until` stops the check after that day (a goal's deadline). A form can't be saved while it
   * runs, so not for long on a dead line: the server checks again on saving.
   */
  checkSlots: (input: CommitmentInput & { id?: string; ignore_goal?: string; until?: string }) =>
    within(8_000, authed<CommitmentCheck>('POST', '/commitments/check', { body: input })),

  saveCommitment: (input: CommitmentInput, id?: string) =>
    id
      ? authed<{ commitment_id: string }>('PATCH', `/commitments/${id}`, { body: input })
      : authed<{ commitment_id: string }>('POST', '/commitments', { body: input }),

  deleteCommitment: (id: string) => authed('DELETE', `/commitments/${id}`),

  saveReminder: (input: ReminderInput, id?: string) =>
    id
      ? authed<Reminder>('PATCH', `/reminders/${id}`, { body: input })
      : authed<Reminder>('POST', '/reminders', { body: input }),

  deleteReminder: (id: string) => authed('DELETE', `/reminders/${id}`),

  /** Where the server reaches this phone when it holds an alarm back. */
  registerDevice: (token: string) =>
    authed<{ registered: boolean }>('POST', '/devices', { body: { token, platform: 'android' } }),

  /** The alarms this phone has set: the server nudges it when one is due. */
  putAlarms: (alarms: { id: string; kind: 'notify' | 'call'; at: string }[]) =>
    authed<{ alarms: number }>('PUT', '/alarms', { body: { alarms } }),

  /** What the phone allows and what its last reminders and calls did. */
  putPhone: (report: { app_version: string; model: string; os_version: string; checks: object; log: object[] }) =>
    authed<{ saved: boolean }>('PUT', '/phone', { body: report }),

  exportData: () => authed<Record<string, unknown>>('GET', '/export', { timeoutMs: 60_000 }),

  deleteAccount: () => authed('DELETE', '/account'),

  /** One turn of a call: what they said (a clip, or text) → the answer and what it changed. */
  callTurn: (input: CallTurnInput) => authed<CallTurn>('POST', '/call/turn', { body: input, timeoutMs: 25_000 }),

  /** Sends the recording itself as the body (the server also takes multipart). */
  transcribe: async (fileUri: string, mime = 'audio/mp4') => {
    // a file on the phone; in a browser the recording is a blob: URL
    const bytes = new Uint8Array(
      Platform.OS === 'web' ? await (await fetch(fileUri)).arrayBuffer() : await new File(fileUri).arrayBuffer(),
    );
    return await authed<Transcript>('POST', '/assistant/transcribe', { raw: { bytes, type: mime }, timeoutMs: 90_000 });
  },

  /** `run_id`: the plan this goes on from, and what was taken out of it by hand (`left`). */
  plan: (text: string, meta: { confidence?: number | null; language?: string | null; run_id?: string; left?: number[] } = {}) =>
    authed<AssistantPlan>('POST', '/assistant/plan', { body: { text, ...meta }, timeoutMs: 90_000 }),

  answer: (runId: string, index: number, answer: string) =>
    authed<AssistantPlan>('POST', '/assistant/answer', { body: { run_id: runId, index, answer }, timeoutMs: 90_000 }),

  apply: (runId: string, indexes: number[]) =>
    authed<ApplyResult>('POST', '/assistant/apply', { body: { run_id: runId, indexes } }),

  undo: (runId: string) => authed('POST', '/assistant/undo', { body: { run_id: runId } }),

  /** The spoken reply as base64 MP3 (ElevenLabs on the server). */
  speech: (text: string, language: string) =>
    authed<{ audio: string; mime: string }>('POST', '/assistant/speak', {
      body: { text, language },
      query: { format: 'json' },
      timeoutMs: 30_000,
    }),
};
