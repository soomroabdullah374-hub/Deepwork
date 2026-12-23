// Shapes returned by the database functions (db/api.sql), as the Edge Functions use them.

export interface Rule {
  goal_id: string;
  weekdays: number[];
  start_time: string; // "20:00:00"
  duration_min: number;
  /** Remind this many minutes before (0: no reminder; null: the profile's default). */
  lead_min: number | null;
  /** Ring like a call this many minutes before (0: no call; null: the profile's default). */
  call_lead_min: number | null;
}

export interface Milestone {
  id: string;
  position: number;
  title: string;
  done_at: string | null;
}

export interface Goal {
  id: string;
  title: string;
  why: string | null;
  start_date: string | null; // "YYYY-MM-DD", sessions begin on it
  deadline: string; // "YYYY-MM-DD"
  status: 'active' | 'paused' | 'done';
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
  about: 'note' | 'schedule';
  /** notify: never a call. */
  mode: 'call' | 'notify';
  at_time: string; // "17:00:00"
  on_date: string | null;
  weekdays: number[];
  /** Minutes before its time; null: the usual ones. 0: no notification before it, the call right at it. */
  lead_min: number | null;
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
  /** 1–5: how it felt. */
  rating: number | null;
  note: string | null;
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
  theme: string;
  notifications_enabled: boolean;
  hide_titles: boolean;
  speak_replies: boolean;
  assistant_auto_apply: boolean;
  default_lead_min: number;
  default_call_min: number;
  call_for: 'all' | 'focus' | 'off';
  call_mode: 'missed' | 'always';
  daily_call_at: string | null;
  evening_at: string | null;
  weekly_target_min: number | null;
  onboarded_at: string | null;
}

export interface AppState {
  now: string;
  profile: Profile;
  goals: Goal[];
  commitments: Commitment[];
  reminders: Reminder[];
  blocks: Block[];
  conflicts: unknown[];
  streak: { count: number; since: string | null };
}

/** Blocks that hold their time (cancelled and skipped ones free it). */
export function occupies(b: Pick<Block, 'status'>): boolean {
  return b.status !== 'cancelled' && b.status !== 'skipped';
}

/**
 * A generated session that a rhythm edit replaces (regenerate_goal() deletes these). Any
 * other session of the goal is kept, and its day gets no new rule session.
 */
export function regenerable(b: Block, now: Date): boolean {
  return b.kind === 'session' && b.status === 'planned' && b.created_by === 'generator' && b.slot_start !== null &&
    new Date(b.slot_start).getTime() === new Date(b.starts_at).getTime() && new Date(b.starts_at) > now;
}
