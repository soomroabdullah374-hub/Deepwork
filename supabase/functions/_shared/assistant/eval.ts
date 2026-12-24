// The assistant's exam: 40 sentences from 02_Prompts/ASSISTANT_SYSTEM_PROMPT.md, more for goals,
// reminders, calls and alert times, and a few that go on from what was said before. Fixed "now" (Sunday 25 Oct 2026, 17:15, Asia/Karachi),
// text input, real model, and the context as the app builds it.
// A case passes when the plan's actions match on type, ids, start_local and duration
// (plus weekly repeat days and rhythm fields where the case states them). A clarify
// counts as correct when a clarify is expected. Titles are not compared.

import { config } from '../env.ts';
import { type Earlier, planNext } from './follow.ts';
import type { Tokens } from './llm.ts';
import { DAILY_CALL, planWithLlm, promptContext } from './planner.ts';
import { SCHEDULE_TITLE } from './resolve.ts';
import { type Plan, type PlanAction, PlanSchema } from './schema.ts';
import type { AppState, Block, Goal } from '../state.ts';
import { localToUtc } from '../time.ts';
import { transcribeSpoken } from './stt.ts';
import { speak } from './tts.ts';

const TZ = 'Asia/Karachi';
const NOW = localToUtc('2026-10-25T17:15', TZ);

const goal = (id: string, title: string, deadline: string, weekdays: number[], start_time: string, duration_min: number): Goal => ({
  id, title, deadline, why: null, start_date: null, status: 'active', created_at: '2026-10-01T00:00:00Z',
  rule: { goal_id: id, weekdays, start_time, duration_min, lead_min: null, call_lead_min: null },
  milestones: [], sessions_done: 0, minutes_done: 0,
});

export const EVAL_GOALS: Goal[] = [
  goal('g_ai', 'Finish AI Agent portfolio project', '2026-12-15', [1, 3, 6], '20:00', 90),
  goal('g_cloud', 'Cloud Data Engineering labs', '2026-12-31', [0], '18:00', 60),
  goal('g_case', 'Write the freelance case study', '2026-11-30', [2], '09:00', 60),
];

const block = (id: string, kind: Block['kind'], title: string, start: string, end: string, of: Partial<Block>): Block => ({
  id, kind, title, goal_id: null, commitment_id: null,
  starts_at: localToUtc(start, TZ).toISOString(), ends_at: localToUtc(end, TZ).toISOString(), slot_start: localToUtc(start, TZ).toISOString(),
  status: 'planned', minutes_done: null, planned_min: null, rating: null, note: null, lead_min: null, call_lead_min: null,
  started_at: null, finished_at: null, created_by: 'generator', ...of,
});
const session = (id: string, of: Goal, start: string, end: string) => block(id, 'session', of.title, start, end, { goal_id: of.id });
const classOn = (date: string) => block(`c_class@${date}`, 'commitment', 'Training class', `${date}T14:00`, `${date}T17:00`, { commitment_id: 'c_class' });

export const EVAL_STATE: AppState = {
  now: NOW.toISOString(),
  profile: {
    user_id: 'eval', display_name: 'Tester', timezone: TZ, language: 'en', quiet_start: '23:00:00', quiet_end: '07:00:00',
    briefing_at: '07:30:00', theme: 'auto', notifications_enabled: true, hide_titles: false, speak_replies: true, assistant_auto_apply: false,
    default_lead_min: 10, default_call_min: 5, call_for: 'all', call_mode: 'missed', daily_call_at: '07:00:00', evening_at: null,
    weekly_target_min: null, onboarded_at: '2026-10-01T00:00:00Z',
  },
  goals: EVAL_GOALS,
  commitments: [{
    id: 'c_class', title: 'Training class', weekdays: [1, 2, 3, 4], start_time: '14:00:00', duration_min: 180, one_off_date: null,
    starts_on: '2026-10-01', note: null, focus: false, lead_min: null, call_lead_min: null, created_by: 'app', created_at: '2026-10-01T00:00:00Z',
  }],
  reminders: [{
    id: 'r_vitamins', title: 'Take vitamins', about: 'note', mode: 'notify', at_time: '09:00:00', on_date: null,
    weekdays: [0, 1, 2, 3, 4, 5, 6], lead_min: null, call_lead_min: null, enabled: true, created_by: 'app', created_at: '2026-10-01T00:00:00Z',
  }],
  blocks: [
    session('s_sun25', EVAL_GOALS[1], '2026-10-25T18:00', '2026-10-25T19:00'),
    session('s_mon26', EVAL_GOALS[0], '2026-10-26T20:00', '2026-10-26T21:30'),
    session('s_wed28', EVAL_GOALS[0], '2026-10-28T20:00', '2026-10-28T21:30'),
    ...['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29'].map(classOn),
  ],
  conflicts: [],
  streak: { count: 0, since: null },
};

export const EVAL_CONTEXT = promptContext(EVAL_STATE, NOW);

type Rhythm = { weekdays: number[]; start_time: string; duration_min: number };

type Expect =
  | { type: 'clarify' }
  | { type: 'none' }
  | { type: 'add_commitment'; start: string; min: number; repeat?: number[]; focus?: true }
  | { type: 'add_session'; goal: string; start: string; min: number }
  | { type: 'move_session'; session?: string; commitment?: string; from?: string; start: string }
  | { type: 'cancel_session'; session: string }
  | { type: 'delete_commitment'; commitment: string; scope: 'one' | 'series'; date?: string }
  | { type: 'update_rule'; goal?: string; commitment?: string; rule: Partial<Rhythm> }
  /** `until` may be a month ("2027-03"); a rhythm they did not say must be left open. */
  | { type: 'add_goal'; until: string; rule: Partial<Rhythm> }
  /** `usual`: a notification, then a call. `start: null`: right away, about today or that `day`. */
  | { type: 'add_reminder'; mode: 'usual' | 'call' | 'notify'; about: 'note' | 'schedule'; start: string | null; day?: string; repeat?: number[] }
  | { type: 'delete_reminder'; reminder: string }
  | { type: 'set_alerts'; lead?: number; call?: number; goal?: string; commitment?: string }
  | { type: 'show_schedule'; date: string; until?: string }
  | { type: 'start_now'; goal?: string; min?: number };

export interface EvalCase {
  n: number;
  text: string;
  expect: Expect[];
  /** Another good answer. */
  or?: Expect[];
  /** What they said right before it, with the plan that came of it: still waiting for a yes unless it says more. */
  after?: { text: string; actions: Partial<PlanAction>[]; now?: Earlier['now'] };
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const clarify: Expect = { type: 'clarify' };
const none: Expect = { type: 'none' };

const gymOnTuesday = {
  text: 'Gym on Tuesday at 7 pm',
  actions: [{ type: 'add_commitment' as const, summary: 'Gym', title: 'Gym', start_local: '2026-10-27T19:00', duration_min: 60 }],
};
const milk = { type: 'add_reminder' as const, summary: 'Milk', title: 'Doodh lana', start_local: '2026-10-26T17:00' };
const newClass = {
  text: 'I have a training class from Monday to Thursday, 2 to 5 pm',
  actions: [{ type: 'add_commitment' as const, summary: 'Class', title: 'Training class', start_local: '2026-10-26T14:00', duration_min: 180, repeat_weekdays: [1, 2, 3, 4] }],
  now: 'done' as const,
};

export const EVAL_CASES: EvalCase[] = [
  { n: 1, text: 'Add gym on Sunday at seven for an hour', expect: [clarify] },
  { n: 2, text: 'Every Sunday gym at 7 pm for an hour', expect: [{ type: 'add_commitment', start: '2026-11-01T19:00', min: 60, repeat: [0] }] },
  { n: 3, text: "Move Monday's portfolio session to Thursday at eight", expect: [{ type: 'move_session', session: 's_mon26', start: '2026-10-29T20:00' }] },
  { n: 4, text: 'Put a cloud lab on Friday', expect: [clarify] },
  { n: 5, text: "Cancel tonight's lab", expect: [{ type: 'cancel_session', session: 's_sun25' }] },
  { n: 6, text: 'kal shaam 7 baje gym add kar do', expect: [{ type: 'add_commitment', start: '2026-10-26T19:00', min: 60 }] },
  { n: 7, text: 'peer wala AI session budh ko shift kar do raat 9 baje', expect: [{ type: 'move_session', session: 's_mon26', start: '2026-10-28T21:00' }] },
  { n: 8, text: 'har itwaar subah 10 baje parhai ka ek ghanta rakh do', expect: [{ type: 'add_commitment', start: '2026-11-01T10:00', min: 60, repeat: [0] }] },
  { n: 9, text: 'aaj ka lab cancel kar do', expect: [{ type: 'cancel_session', session: 's_sun25' }] },
  { n: 10, text: 'juma ko sarhe 8 baje case study ka session daal do', expect: [{ type: 'add_session', goal: 'g_case', start: '2026-10-30T20:30', min: 60 }] },
  { n: 11, text: 'Make my AI sessions 2 hours instead of 90 minutes', expect: [{ type: 'update_rule', goal: 'g_ai', rule: { duration_min: 120 } }] },
  { n: 12, text: 'Remind me 15 minutes before instead of 10', expect: [{ type: 'set_alerts', lead: 15 }] },
  { n: 13, text: 'Training class is cancelled this Thursday', expect: [{ type: 'delete_commitment', commitment: 'c_class', scope: 'one', date: '2026-10-29' }] },
  { n: 14, text: "I don't have class anymore", expect: [{ type: 'delete_commitment', commitment: 'c_class', scope: 'series' }] },
  { n: 15, text: 'Add a doctor visit tomorrow at 11', expect: [{ type: 'add_commitment', start: '2026-10-26T11:00', min: 60 }] },
  { n: 16, text: 'parson dopahar 2 baje meeting hai', expect: [{ type: 'add_commitment', start: '2026-10-27T14:00', min: 60 }] },
  { n: 17, text: "Shift Wednesday's session one hour earlier", expect: [{ type: 'move_session', session: 's_wed28', start: '2026-10-28T19:00' }] },
  { n: 18, text: 'Skip Saturday', expect: [clarify] },
  { n: 19, text: "What's on tomorrow?", expect: [{ type: 'show_schedule', date: '2026-10-26' }] },
  { n: 20, text: 'Thanks', expect: [none] },
  { n: 21, text: 'AI wale sessions ab mangal aur jumeraat ko kar do', expect: [{ type: 'update_rule', goal: 'g_ai', rule: { weekdays: [2, 4] } }] },
  { n: 22, text: 'Add study block at 3', expect: [clarify] },
  { n: 23, text: 'Put case study on Tuesday at 9 for 2 hours', expect: [{ type: 'add_session', goal: 'g_case', start: '2026-10-27T09:00', min: 120 }] },
  { n: 24, text: 'raat 11 baje 30 minute reading', expect: [{ type: 'add_commitment', start: '2026-10-25T23:00', min: 30 }] },
  { n: 25, text: "Move tonight's lab to 8", expect: [{ type: 'move_session', session: 's_sun25', start: '2026-10-25T20:00' }] },
  { n: 26, text: 'Cancel everything tomorrow', expect: [{ type: 'cancel_session', session: 's_mon26' }, clarify] },
  { n: 27, text: 'budh ko 6 baje gym, juma ko bhi', expect: [{ type: 'add_commitment', start: '2026-10-28T18:00', min: 60 }, { type: 'add_commitment', start: '2026-10-30T18:00', min: 60 }] },
  { n: 28, text: 'Add a new goal: learn Spanish by March', expect: [{ type: 'add_goal', until: '2027-03', rule: {} }], or: [clarify] },
  { n: 29, text: 'Paune 9 baje case study', expect: [clarify] },
  { n: 30, text: 'Move the gym', expect: [clarify] },
  { n: 31, text: 'sawa 7 baje subah walk add karo har roz', expect: [{ type: 'add_commitment', start: '2026-10-26T07:15', min: 60, repeat: [0, 1, 2, 3, 4, 5, 6] }] },
  { n: 32, text: 'Lab ko kal shift kar do same time', expect: [{ type: 'move_session', session: 's_sun25', start: '2026-10-26T18:00' }] },
  { n: 33, text: 'Delete the doctor visit', expect: [clarify] },
  { n: 34, text: 'I want to start my AI session now', expect: [{ type: 'start_now', goal: 'g_ai' }] },
  { n: 35, text: 'Mere Monday ke AI session ko 30 minute late kar do', expect: [{ type: 'move_session', session: 's_mon26', start: '2026-10-26T20:30' }] },
  { n: 36, text: 'Add gym next Sunday 6 pm', expect: [{ type: 'add_commitment', start: '2026-11-01T18:00', min: 60 }] },
  { n: 37, text: 'Block Friday evening for family', expect: [clarify] },
  { n: 38, text: 'Kal subah 9 se 11 tak kaam', expect: [{ type: 'add_commitment', start: '2026-10-26T09:00', min: 120 }] },
  { n: 39, text: "Move Saturday's missed session to Monday 6 pm", expect: [{ type: 'add_session', goal: 'g_ai', start: '2026-10-26T18:00', min: 90 }] },
  { n: 40, text: 'asdf qwerty', expect: [clarify] },
  // reminders and calls
  { n: 41, text: 'Call me at 6:30 tonight and remind me to take my medicine', expect: [{ type: 'add_reminder', mode: 'call', about: 'note', start: '2026-10-25T18:30' }] },
  { n: 42, text: 'mujhe roz subah 8 baje call kar ke mera schedule batao', expect: [{ type: 'add_reminder', mode: 'call', about: 'schedule', start: '2026-10-26T08:00', repeat: EVERY_DAY }], or: [{ type: 'delete_reminder', reminder: DAILY_CALL }, { type: 'add_reminder', mode: 'call', about: 'schedule', start: '2026-10-26T08:00', repeat: EVERY_DAY }] },
  { n: 43, text: 'aaj ka schedule kya hai?', expect: [{ type: 'show_schedule', date: '2026-10-25' }] },
  { n: 44, text: 'Call me and tell me my schedule', expect: [{ type: 'add_reminder', mode: 'call', about: 'schedule', start: null }] },
  { n: 45, text: "Don't call me before my training class", expect: [{ type: 'set_alerts', call: 0, commitment: 'c_class' }] },
  { n: 46, text: 'Har Monday Wednesday Friday raat 9 baje Python seekhna hai 15 January tak, goal bana do', expect: [{ type: 'add_goal', until: '2027-01-15', rule: { weekdays: [1, 3, 5], start_time: '21:00' } }] },
  { n: 47, text: 'Deep work tomorrow 3 to 5 pm', expect: [{ type: 'add_commitment', start: '2026-10-26T15:00', min: 120, focus: true }] },
  { n: 48, text: 'kal ki class 4 baje kar do', expect: [{ type: 'move_session', commitment: 'c_class', from: '2026-10-26', start: '2026-10-26T16:00' }] },
  { n: 49, text: 'Training class is at 3 pm from now on', expect: [{ type: 'update_rule', commitment: 'c_class', rule: { start_time: '15:00' } }] },
  { n: 50, text: 'Stop the daily call', expect: [{ type: 'delete_reminder', reminder: DAILY_CALL }] },
  { n: 51, text: 'Show me my week', expect: [{ type: 'show_schedule', date: '2026-10-25', until: '2026-10-31' }] },
  { n: 52, text: 'Start deep work for 45 minutes', expect: [{ type: 'start_now', min: 45 }] },
  { n: 53, text: 'Call me 5 minutes before every session and remind me 20 minutes before', expect: [{ type: 'set_alerts', lead: 20, call: 5 }] },
  { n: 54, text: 'Remind me in 20 minutes to drink water', expect: [{ type: 'add_reminder', mode: 'call', about: 'note', start: '2026-10-25T17:35' }] },
  { n: 55, text: 'mujhe 5 minute baad call karo', expect: [{ type: 'add_reminder', mode: 'call', about: 'schedule', start: '2026-10-25T17:20' }] },
  { n: 56, text: 'vitamins wala reminder band kar do', expect: [{ type: 'delete_reminder', reminder: 'r_vitamins' }] },
  { n: 57, text: 'Har jumeraat shaam 6 baje ammi ko phone karna yaad dilana', expect: [{ type: 'add_reminder', mode: 'usual', about: 'note', start: '2026-10-29T18:00', repeat: [4] }] },
  { n: 58, text: 'Main kal kab free hoon?', expect: [{ type: 'show_schedule', date: '2026-10-26' }] },
  { n: 59, text: 'Remind me to pay the electricity bill at 9 tonight', expect: [{ type: 'add_reminder', mode: 'usual', about: 'note', start: '2026-10-25T21:00' }] },
  { n: 60, text: 'kal shaam 5 baje sirf notification bhejna ke kapray uthane hain, call mat karna', expect: [{ type: 'add_reminder', mode: 'notify', about: 'note', start: '2026-10-26T17:00' }] },
  { n: 61, text: 'Give me a ring and go through my plan for tomorrow with me', expect: [{ type: 'add_reminder', mode: 'call', about: 'schedule', start: null, day: '2026-10-26' }] },
  { n: 62, text: 'mera phone baja do aur bata do ke aaj kya kya karna hai', expect: [{ type: 'add_reminder', mode: 'call', about: 'schedule', start: null }] },
  { n: 63, text: 'raat 9:15 pe call karke yaad dilana ke dawai leni hai', expect: [{ type: 'add_reminder', mode: 'call', about: 'note', start: '2026-10-25T21:15' }] },
  // the conversation goes on
  { n: 64, after: gymOnTuesday, text: 'No, make it 8', expect: [{ type: 'add_commitment', start: '2026-10-27T20:00', min: 60 }] },
  { n: 65, after: gymOnTuesday, text: 'Yes, and remind me to buy milk tomorrow at 5 pm', expect: [{ type: 'add_commitment', start: '2026-10-27T19:00', min: 60 }, { type: 'add_reminder', mode: 'usual', about: 'note', start: '2026-10-26T17:00' }] },
  { n: 66, after: gymOnTuesday, text: 'aur jumme ko bhi isi waqt', expect: [{ type: 'add_commitment', start: '2026-10-27T19:00', min: 60 }, { type: 'add_commitment', start: '2026-10-30T19:00', min: 60 }] },
  { n: 67, after: { text: 'Mangal ko shaam 7 baje gym, aur kal 5 baje doodh lana yaad dilana', actions: [...gymOnTuesday.actions, milk] }, text: 'gym rehne do', expect: [{ type: 'add_reminder', mode: 'usual', about: 'note', start: '2026-10-26T17:00' }] },
  { n: 68, after: gymOnTuesday, text: 'do ghante ka kar do', expect: [{ type: 'add_commitment', start: '2026-10-27T19:00', min: 120 }] },
  { n: 69, after: gymOnTuesday, text: 'Never mind', expect: [none] },
  { n: 70, after: { ...gymOnTuesday, now: 'gone' }, text: 'Then make it Wednesday', expect: [{ type: 'add_commitment', start: '2026-10-28T19:00', min: 60 }] },
  { n: 71, after: newClass, text: 'It starts an hour later, same length', expect: [{ type: 'update_rule', commitment: 'c_class', rule: { start_time: '15:00' } }] },
  { n: 72, after: newClass, text: 'jumeraat ko class nahi hoti, baqi din theek hain', expect: [{ type: 'update_rule', commitment: 'c_class', rule: { weekdays: [1, 2, 3] } }] },
];

/** Everything that does something (a plan that only talks has none of these). */
const ACTS = new Set([
  'add_commitment', 'add_session', 'move_session', 'cancel_session', 'delete_commitment', 'update_rule',
  'add_goal', 'add_reminder', 'delete_reminder', 'set_alerts', 'show_schedule', 'start_now',
]);
const sameSet = (a: number[], b: number[]) =>
  a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

function matches(e: Expect, a: PlanAction): boolean {
  if (e.type !== a.type) return false;
  switch (e.type) {
    case 'clarify':
    case 'none':
      return true;
    case 'add_commitment':
      return a.start_local === e.start && (a.duration_min ?? 60) === e.min && sameSet(a.repeat_weekdays ?? [], e.repeat ?? []) && (!e.focus || a.focus === true);
    case 'add_session': {
      const goal = EVAL_GOALS.find((g) => g.id === a.goal_id);
      return a.goal_id === e.goal && a.start_local === e.start && (a.duration_min ?? goal?.rule?.duration_min) === e.min;
    }
    case 'move_session':
      return a.session_id === e.session && a.commitment_id === e.commitment && (!e.from || a.from_date === e.from) && a.start_local === e.start;
    case 'cancel_session':
      return a.session_id === e.session;
    case 'delete_commitment': {
      const scope = a.scope ?? (a.start_local ? 'one' : 'series');
      if (a.commitment_id !== e.commitment || scope !== e.scope) return false;
      // one occurrence: the day decides which one (its time comes from the commitment)
      return e.scope === 'series' || a.start_local?.slice(0, 10) === e.date;
    }
    case 'update_rule': {
      const now = e.goal ? EVAL_GOALS.find((g) => g.id === e.goal)?.rule : EVAL_STATE.commitments.find((c) => c.id === e.commitment);
      if (!now || a.goal_id !== e.goal || a.commitment_id !== e.commitment) return false;
      const of = ({ weekdays, start_time, duration_min }: Rhythm): Rhythm => ({ weekdays, start_time: start_time.slice(0, 5), duration_min });
      const got = { ...of(now), ...stripUndefined(a.rule ?? {}) };
      const want = { ...of(now), ...e.rule };
      return sameSet(got.weekdays, want.weekdays) && got.start_time === want.start_time && got.duration_min === want.duration_min;
    }
    case 'add_goal':
      return (a.until_date ?? '').startsWith(e.until) && sameSet(a.rule?.weekdays ?? [], e.rule.weekdays ?? []) &&
        a.rule?.start_time === e.rule.start_time;
    case 'add_reminder': {
      const today = '2026-10-25';
      const now = (!a.start_local || a.start_local === `${today}T17:15`) && (a.from_date ?? today) === (e.day ?? today);
      // no mode, or the usual minutes spelled out
      const mode = a.mode ?? (a.call_lead_min === 0 ? 'notify' : 'usual');
      return mode === e.mode && (e.about === 'note') === (!!a.title && !SCHEDULE_TITLE.test(a.title)) && sameSet(a.repeat_weekdays ?? [], e.repeat ?? []) &&
        // a repeat's first day does not matter, its time does
        (e.start === null ? now : e.repeat ? a.start_local?.slice(11) === e.start.slice(11) : a.start_local === e.start);
    }
    case 'delete_reminder':
      return a.reminder_id === e.reminder;
    case 'set_alerts':
      return a.lead_min === e.lead && a.call_lead_min === e.call && a.goal_id === e.goal && a.commitment_id === e.commitment && !a.session_id;
    case 'show_schedule':
      return (a.start_local ?? '2026-10-25').slice(0, 10) === e.date &&
        (e.until ? !!a.until_date && a.until_date >= e.until : !a.until_date || a.until_date === e.date);
    case 'start_now':
      return (!e.goal || a.goal_id === e.goal || EVAL_STATE.blocks.some((b) => b.id === a.session_id && b.goal_id === e.goal)) &&
        (!e.min || a.duration_min === e.min);
  }
}

function stripUndefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Order-insensitive: every expected action matched by a distinct one, no extra changes. */
export function scorePlan(c: EvalCase, plan: Plan): boolean {
  return [c.expect, ...(c.or ? [c.or] : [])].some((expect) => scoreOne(expect, plan));
}

function scoreOne(expect: Expect[], plan: Plan): boolean {
  const expectActs = expect.some((e) => ACTS.has(e.type));
  const got = plan.actions.filter((a) => a.type !== 'none' || !expectActs);
  if (expect.length === 1 && expect[0].type === 'none') return got.every((a) => a.type === 'none');
  if (expect.every((e) => e.type === 'clarify')) return got.some((a) => a.type === 'clarify') && got.every((a) => !ACTS.has(a.type));
  const used = new Set<number>();
  for (const e of expect) {
    const i = got.findIndex((a, idx) => !used.has(idx) && matches(e, a));
    if (i < 0) return false;
    used.add(i);
  }
  return got.every((a, idx) => used.has(idx) || !ACTS.has(a.type));
}

export interface EvalResult {
  n: number;
  text: string;
  pass: boolean;
  expected: Expect[];
  got: Partial<PlanAction>[];
  reply?: string;
  attempts?: number;
  model?: string | null;
  tokens?: Tokens;
  error?: string;
  ms: number;
}

const compact = ({ summary: _summary, expect_free: _free, ...a }: PlanAction): Partial<PlanAction> => stripUndefined(a) as Partial<PlanAction>;

const before = ({ after }: EvalCase): Earlier | null => after
  ? { transcript: after.text, plan: PlanSchema.parse({ reply_language: 'en', reply_text: '', reply_tts: '', actions: after.actions }), now: after.now ?? 'waiting' }
  : null;

/** `standIn`: 0 is the main model, 1 the first one that stands in for it, 2 the next. */
export async function runEval(numbers?: number[], standIn = 0): Promise<{ results: EvalResult[]; passed: number; total: number }> {
  const cases = numbers?.length ? EVAL_CASES.filter((c) => numbers.includes(c.n)) : EVAL_CASES;
  const results: EvalResult[] = [];
  for (const c of cases) {
    const t0 = Date.now();
    try {
      // nobody waits for the exam: it is about one model, so nothing stands in for that one
      const { plan, attempts, model, tokens } = await planNext(before(c), c.text, EVAL_CONTEXT, {
        model: config.llm.standIns[standIn - 1], standIns: [], waitBudgetMs: 60_000,
      });
      results.push({
        n: c.n, text: c.text, pass: scorePlan(c, plan), expected: c.expect, got: plan.actions.map(compact),
        reply: plan.reply_text, attempts, model, tokens, ms: Date.now() - t0,
      });
    } catch (err) {
      results.push({
        n: c.n, text: c.text, pass: false, expected: c.expect, got: [],
        error: err instanceof Error ? err.message : String(err), ms: Date.now() - t0,
      });
    }
  }
  return { results, passed: results.filter((r) => r.pass).length, total: results.length };
}

// The voice path end to end with the real providers, in the same fixed context: each phrase
// is spoken by ElevenLabs (or sent as a recording), written down the way the assistant does it,
// and the reply is voiced. Urdu speech is written in Urdu script here: that is what a
// speaker of "Roman Urdu" says.
export interface VoicePhrase {
  means: string;
  language: string;
  text?: string;
  /** A recording to use instead of synthesising `text`… */
  audio_base64?: string;
  /** …or one of the recordings in this repository (supabase/tests/audio). */
  audio_url?: string;
  /** Plan as for someone whose app language is Roman Urdu. */
  roman_urdu?: boolean;
}

const FIXTURES = 'https://raw.githubusercontent.com/soomroabdullah374-hub/Deepwork/';

async function recording(p: VoicePhrase): Promise<Uint8Array<ArrayBuffer> | null> {
  if (p.audio_base64) return Uint8Array.from(atob(p.audio_base64), (ch) => ch.charCodeAt(0));
  if (!p.audio_url) return null;
  if (!p.audio_url.startsWith(FIXTURES)) throw new Error('Recordings must come from this repository.');
  const res = await fetch(p.audio_url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Could not fetch the recording (${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

export const VOICE_PHRASES: VoicePhrase[] = [
  { text: 'کل شام سات بجے جم شامل کر دو', language: 'ur', means: 'kal shaam 7 baje gym add kar do' },
  { text: 'پیر والا پورٹفولیو سیشن جمعرات کو آٹھ بجے کر دو', language: 'ur', means: "Monday's portfolio session to Thursday 8" },
  { text: "Move Monday's portfolio session to Thursday at eight", language: 'en', means: 'English' },
];

const reasonOf = (err: unknown) => (err as { extra?: { reason?: string } }).extra?.reason;
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function runVoiceCheck(phrases: VoicePhrase[] = VOICE_PHRASES) {
  const names = [...EVAL_GOALS, ...EVAL_STATE.commitments].map((x) => x.title);
  const results: Record<string, unknown>[] = [];
  for (const p of phrases) {
    const t0 = Date.now();
    try {
      const audio = (await recording(p)) ?? (await speak(p.text ?? '', p.language)).bytes;
      const heard = await transcribeSpoken(audio, { names, urdu: p.roman_urdu });
      const { plan } = await planWithLlm(heard.text, { ...EVAL_CONTEXT, romanUrdu: p.roman_urdu });
      let reply_voice: string;
      try {
        reply_voice = plan.reply_tts ? `${Math.round((await speak(plan.reply_tts, plan.reply_language)).bytes.length / 1024)} KB` : 'none';
      } catch (err) {
        reply_voice = `failed: ${reasonOf(err) ?? messageOf(err)}`;
      }
      results.push({
        means: p.means, heard: heard.text, language: heard.language, confidence: heard.confidence,
        actions: plan.actions.map(compact), reply_language: plan.reply_language, reply_text: plan.reply_text,
        reply_tts: plan.reply_tts, reply_voice, audio_kb: Math.round(audio.length / 1024), ms: Date.now() - t0,
      });
    } catch (err) {
      results.push({ means: p.means, error: messageOf(err), reason: reasonOf(err), ms: Date.now() - t0 });
    }
  }
  return results;
}
