// The sample world from the design specs: Karachi, Sunday 25 Oct 2026, 17:15.

import { localToUtc } from '../time';
import type { AppState, Block, Commitment, Goal, Reminder } from '../types';

export const TZ = 'Asia/Karachi';
export const NOW = new Date('2026-10-25T12:15:00Z');
const at = (local: string) => localToUtc(local, TZ).toISOString();

export function block(id: string, kind: Block['kind'], title: string, start: string, end: string, extra: Partial<Block> = {}): Block {
  return {
    id, kind, goal_id: null, commitment_id: null, title,
    starts_at: at(start), ends_at: at(end), slot_start: at(start),
    status: 'planned', minutes_done: null, planned_min: null, rating: null, note: null, lead_min: null, call_lead_min: null, started_at: null, finished_at: null, created_by: 'generator',
    ...extra,
  };
}

const goal = (id: string, title: string, weekdays: number[], start: string, minutes: number, deadline: string, done: number, total: number): Goal => ({
  id, title, why: null, start_date: null, deadline, status: 'active', created_at: '2026-10-05T00:00:00Z',
  rule: { goal_id: id, weekdays, start_time: `${start}:00`, duration_min: minutes, lead_min: 10, call_lead_min: 5 },
  milestones: Array.from({ length: total }, (_, i) => ({ id: `${id}-m${i}`, position: i, title: `Step ${i + 1}`, done_at: i < done ? '2026-10-20T00:00:00Z' : null })),
  sessions_done: 2, minutes_done: 175,
});

export const commitment = (id: string, title: string, weekdays: number[], start: string, minutes: number, over: Partial<Commitment> = {}): Commitment => ({
  id, title, weekdays, start_time: `${start}:00`, duration_min: minutes, one_off_date: null, starts_on: null,
  note: null, focus: false, lead_min: null, call_lead_min: null, created_by: 'app', created_at: '2026-10-05T00:00:00Z', ...over,
});

export const reminder = (id: string, title: string, at: string, over: Partial<Reminder> = {}): Reminder => ({
  id, title, about: 'note', mode: 'call', at_time: `${at}:00`, on_date: null, weekdays: [0, 1, 2, 3, 4, 5, 6], lead_min: null, call_lead_min: null,
  enabled: true, created_by: 'app', created_at: '2026-10-05T00:00:00Z', ...over,
});

export function makeState(over: Partial<AppState> = {}): AppState {
  return {
    now: NOW.toISOString(),
    profile: {
      user_id: 'u1', display_name: 'Abdullah Soomro', timezone: TZ, language: 'en',
      quiet_start: '23:00:00', quiet_end: '07:00:00', briefing_at: '07:30:00', theme: 'auto',
      notifications_enabled: true, hide_titles: false, speak_replies: true, assistant_auto_apply: false,
      default_lead_min: 30, default_call_min: 15, call_for: 'all', call_mode: 'always',
      daily_call_at: '08:00:00', evening_at: '21:30:00', weekly_target_min: null,
      onboarded_at: '2026-10-01T00:00:00Z',
    },
    goals: [
      goal('g_ai', 'Finish AI Agent portfolio project', [1, 3, 6], '20:00', 90, '2026-12-15', 2, 5),
      goal('g_cloud', 'Cloud Data Engineering labs', [0], '18:00', 60, '2027-01-31', 2, 8),
    ],
    commitments: [commitment('c1', 'Training class', [1], '14:00', 180)],
    reminders: [],
    blocks: [
      block('done1', 'session', 'Cloud Data Engineering labs', '2026-10-25T09:00', '2026-10-25T10:00', { goal_id: 'g_cloud', status: 'done', minutes_done: 60 }),
      block('s_sun25', 'session', 'Cloud Data Engineering labs', '2026-10-25T18:00', '2026-10-25T19:00', { goal_id: 'g_cloud' }),
      block('s_sat24', 'session', 'Finish AI Agent portfolio project', '2026-10-24T20:00', '2026-10-24T21:30', { goal_id: 'g_ai', status: 'missed' }),
      block('s_wed21', 'session', 'Finish AI Agent portfolio project', '2026-10-21T20:00', '2026-10-21T21:30', { goal_id: 'g_ai', status: 'done', minutes_done: 90 }),
      block('s_mon19', 'session', 'Finish AI Agent portfolio project', '2026-10-19T20:00', '2026-10-19T21:30', { goal_id: 'g_ai', status: 'done', minutes_done: 85 }),
      block('s_mon26', 'session', 'Finish AI Agent portfolio project', '2026-10-26T20:00', '2026-10-26T21:30', { goal_id: 'g_ai' }),
      block('c_mon26', 'commitment', 'Training class', '2026-10-26T14:00', '2026-10-26T17:00', { commitment_id: 'c1' }),
    ],
    conflicts: [],
    streak: { count: 1, since: '2026-10-25T04:00:00Z' },
    ...over,
  };
}
