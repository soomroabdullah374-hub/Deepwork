// Shapes the API returns (see supabase/functions and db/api.sql).

export interface Rule {
  goal_id: string;
  weekdays: number[]; // 0 = Sunday
  start_time: string; // "20:00:00"
  duration_min: number;
  /** Remind this many minutes before (0: no reminder, null: the usual time from Settings). */
  lead_min: number | null;
  /** Ring like a call this many minutes before (0: no call, null: the usual time from Settings). */
  call_lead_min: number | null;
}

export interface Milestone {
  id: string;
  position: number;
  title: string;
  done_at: string | null;
}

export type GoalStatus = 'active' | 'paused' | 'done';

export interface Goal {
  id: string;
  title: string;
  why: string | null;
  start_date: string | null; // YYYY-MM-DD, sessions begin on it (null: right away)
  deadline: string; // YYYY-MM-DD
  status: GoalStatus;
  created_at: string;
  rule: Rule | null;
  milestones: Milestone[];
  sessions_done: number;
  minutes_done: number;
}

export interface Commitment {
  id: string;
  title: string;
  weekdays: number[];
  start_time: string;
  duration_min: number;
  one_off_date: string | null;
  starts_on: string | null;
  note: string | null;
  /** Deep work without a goal: its blocks are focus sessions, with a timer. */
  focus: boolean;
  lead_min: number | null;
  call_lead_min: number | null;
  created_by: string;
  created_at: string;
}

/** "Call me at 5", "every morning tell me my day": takes no time on the calendar. */
export interface Reminder {
  id: string;
  title: string;
  /** `schedule`: it tells the day's schedule. */
  about: 'note' | 'schedule';
  mode: 'call' | 'notify';
  at_time: string; // "17:00:00"
  /** Once on this day; otherwise weekly on `weekdays`. */
  on_date: string | null;
  weekdays: number[];
  /** The notification before it: minutes (0: none; null: the usual time from Settings). */
  lead_min: number | null;
  /** The call: minutes before (0: at its time; null: the usual time from Settings). No calls: `mode`. */
  call_lead_min: number | null;
  enabled: boolean;
  created_by: string;
  created_at: string;
}

export type BlockStatus = 'planned' | 'in_progress' | 'done' | 'skipped' | 'missed' | 'snoozed' | 'cancelled';

export interface Block {
  id: string;
  kind: 'session' | 'commitment';
  goal_id: string | null;
  commitment_id: string | null;
  title: string;
  starts_at: string;
  ends_at: string;
  slot_start: string | null;
  status: BlockStatus;
  minutes_done: number | null;
  /** Its planned length, once it was started, ended early or extended. */
  planned_min: number | null;
  /** 1 to 5: how it went. */
  rating: number | null;
  note: string | null;
  /** Reminder and call times of this one only (null: those of its goal or series). */
  lead_min: number | null;
  call_lead_min: number | null;
  started_at: string | null;
  finished_at: string | null;
  created_by: 'app' | 'generator' | 'assistant';
}

export interface Profile {
  user_id: string;
  display_name: string;
  timezone: string;
  language: 'en' | 'ur-Latn';
  quiet_start: string;
  quiet_end: string;
  briefing_at: string | null;
  theme: 'light' | 'dark' | 'auto';
  notifications_enabled: boolean;
  hide_titles: boolean;
  speak_replies: boolean;
  assistant_auto_apply: boolean;
  /** The usual times: minutes before anything on the calendar (0: none). */
  default_lead_min: number;
  default_call_min: number;
  /** What rings: everything, only focus sessions, or nothing. */
  call_for: 'all' | 'focus' | 'off';
  /** `missed`: call only if the reminder wasn't answered. */
  call_mode: 'missed' | 'always';
  /** The daily call that tells the day's schedule (null: off). */
  daily_call_at: string | null;
  evening_at: string | null;
  weekly_target_min: number | null;
  onboarded_at: string | null;
}

export interface GenConflict {
  kind: 'session' | 'commitment';
  ref_id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  clash_id: string | null;
  clash_title: string | null;
  clash_starts_at: string | null;
  clash_ends_at: string | null;
}

export interface AppState {
  now: string;
  profile: Profile;
  goals: Goal[];
  commitments: Commitment[];
  reminders: Reminder[];
  blocks: Block[];
  conflicts: GenConflict[];
  streak: { count: number; since: string | null };
}

export interface Clash {
  id: string | null;
  title: string;
  kind: string;
  starts_at: string;
  ends_at: string;
}

export type ActionType =
  | 'add_commitment' | 'add_session' | 'move_session' | 'cancel_session' | 'delete_commitment' | 'update_rule'
  | 'add_goal' | 'add_reminder' | 'delete_reminder' | 'set_alerts' | 'daily_call'
  | 'show_schedule' | 'start_now' | 'call_now' | 'clarify' | 'none';

export interface AssistantAction {
  index: number;
  type: ActionType;
  status: 'ok' | 'clash' | 'needs_answer' | 'info' | 'invalid';
  summary: string;
  when?: string;
  note?: string;
  /** `when`, `note`, `done_label` and the options say times as 20:00: show them with clockText(). */
  done_label?: string;
  title?: string;
  goal_id?: string;
  session_id?: string;
  commitment_id?: string;
  starts_at?: string;
  ends_at?: string;
  /** The day to show, and the last one when they asked about several. */
  local_date?: string;
  until_date?: string;
  /** Of a reminder or the daily call (which has none when it is switched off). */
  local_start_time?: string;
  about?: 'note' | 'schedule';
  mode?: 'call' | 'notify';
  /** Minutes before, when they said how many; a reminder's call at 0 rings at its time. */
  lead_min?: number;
  call_lead_min?: number;
  duration_min?: number;
  clash?: Clash | null;
  question?: string;
  /** The question in Urdu script, for the voice. */
  question_tts?: string;
  options?: string[];
}

export interface AssistantPlan {
  run_id: string;
  transcript: string;
  reply_language: 'en' | 'ur' | 'ur-Latn';
  reply_text: string;
  reply_tts: string;
  actions: AssistantAction[];
  ready: number;
  auto_applied?: boolean;
  applied?: ApplyResult;
}

export interface ApplyResult {
  applied: { index: number; type: ActionType; id: string | null }[];
  undo_until: string;
}

export interface Transcript {
  text: string;
  language: string | null;
  confidence: number | null;
}

export interface FreeSlot {
  starts_at: string;
  ends_at: string;
  reason: string;
  taken?: { title: string };
}

export interface DraftPlan {
  milestones: { title: string; est_sessions: number | null }[];
  warning: string | null;
  capacity: { sessions: number; hours: number; weeks: number };
  source: 'ai' | 'template';
}

export interface CommitmentCheck {
  ok: boolean;
  occurrences: number;
  clashes: { starts_at: string; ends_at: string; with: Clash; message: string }[];
}

/** What the last weeks looked like (GET /insights). */
export interface Insights {
  days: number;
  sessions: {
    done: number;
    missed: number;
    skipped: number;
    minutes: number;
    planned_minutes: number;
    avg_rating: number | null;
    /** Minutes from the planned start to the real one. */
    avg_late_min: number | null;
  };
  by_day: { day: string; minutes: number; done: number; missed: number; skipped: number }[];
  by_hour: { hour: number; minutes: number; done: number; lost: number; rating: number | null }[];
  by_goal: { goal_id: string | null; title: string; minutes: number; done: number; lost: number }[];
  reasons: { reason: string; times: number }[];
  longest_streak: number;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthResult {
  session: string;
  jwt: string;
  user: AuthUser;
}

export interface Health {
  ok: boolean;
  version: string;
  llm: { configured: boolean; provider: string; model: string };
  speech_to_text: { configured: boolean; provider: string };
  text_to_speech: { configured: boolean; provider: string };
}

// ───────────────────────── reminder calls (POST /call/turn)
export interface CallLine {
  who: 'agent' | 'user';
  text: string;
}

/** Kept by the app between turns and sent back as it came; the server reads it. */
export interface CallPending {
  /** A change planned on the call, waiting for their yes. */
  run_id: string;
  summary: string;
  /** Free times just offered ("YYYY-MM-DDTHH:MM"), so "aath baje" means one of them. */
  offered?: string[];
  /** What this call already changed, so "theek hai" doesn't change it again. */
  done?: string[];
}

/** One thing said on a call. */
export interface CallTurnInput {
  /** What the call is about: something on the calendar, the day, a reminder of your own, or just a test. */
  about: 'block' | 'day' | 'note' | 'test';
  block_id?: string;
  reminder_id?: string;
  /** A reminder in its own words. */
  title?: string;
  history: CallLine[];
  pending?: CallPending | null;
  /** A recording in base64, or the words themselves. */
  audio?: string;
  mime?: string;
  said?: string;
}

export interface CallTurn {
  /** What they said, in Roman Urdu or English. */
  heard: string;
  /** Nothing that sounded like words. */
  silent?: boolean;
  reply?: { text: string; voice: string; language: 'en' | 'ur-Latn' };
  /** `plan`: read out the plan of `date` next; `start`: `block_id` runs now; `finished`: the reminder it was about is settled. */
  action?: { type: string; ok: boolean; block_id?: string | null; date?: string | null; finished?: boolean };
  changed?: boolean;
  pending: CallPending | null;
  end_call?: boolean;
}
