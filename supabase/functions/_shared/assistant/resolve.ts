// Turns the model's plan into concrete, checked actions. Nothing here trusts the model:
// every id is looked up in the user's own data, every time is converted from their zone,
// and every slot is checked against the calendar (and against the rest of the plan).
// The resolved actions are what the app shows and what assistant_apply() executes.

import type { ActionType, Plan, PlanAction } from './schema.ts';
import type { AppState, Block, Commitment, Goal, Reminder } from '../state.ts';
import { occupies, regenerable } from '../state.ts';
import type { Db } from '../db.ts';
import { ASK, OPTION, type Question } from './questions.ts';
import { DAILY_CALL } from './planner.ts';
import {
  addDays,
  addMinutes,
  dayLabel,
  daysBetween,
  hhmm,
  localDate,
  localTime,
  localToUtc,
  minutesBetween,
  partOfDay,
  weekdayOf,
  WEEKDAYS_LONG,
  WEEKDAYS_SHORT,
} from '../time.ts';

export type ActionStatus = 'ok' | 'clash' | 'needs_answer' | 'info' | 'invalid';

export interface Clash {
  id: string | null;
  title: string;
  kind: string;
  starts_at: string;
  ends_at: string;
}

export interface ResolvedRule {
  weekdays: number[];
  start_time: string;
  duration_min: number;
}

/**
 * What an action turns out to be. `daily_call` is the setting behind "call me every morning
 * with my plan"; `call_now` and the other info actions happen in the app.
 */
export type ResolvedType = ActionType | 'daily_call' | 'call_now';

export interface ResolvedAction {
  index: number;
  type: ResolvedType;
  status: ActionStatus;
  /** Card title, e.g. "Add Gym". */
  summary: string;
  /** Card detail line, e.g. "Mon 26 Oct · 19:00–20:00". */
  when?: string;
  /** Status line under the card, e.g. "Free. Starts right after Cloud labs." */
  note?: string;
  /** Line on the saved screen, e.g. "Gym, added Sun 19:00". */
  done_label?: string;
  title?: string;
  goal_id?: string;
  session_id?: string;
  commitment_id?: string;
  occurrence_id?: string;
  starts_at?: string;
  ends_at?: string;
  from_starts_at?: string;
  from_ends_at?: string;
  local_date?: string;
  local_start_time?: string;
  duration_min?: number;
  repeat_weekdays?: number[];
  scope?: 'one' | 'series';
  rule?: ResolvedRule;
  focus?: boolean;
  start_date?: string;
  deadline?: string;
  until_date?: string;
  reminder_id?: string;
  about?: 'note' | 'schedule';
  mode?: 'call' | 'notify';
  lead_min?: number;
  call_lead_min?: number;
  clash?: Clash | null;
  question?: string;
  /** The question for an Urdu voice, in Urdu script. */
  question_tts?: string;
  options?: string[];
}

export const MUTATING_TYPES: ResolvedType[] = [
  'add_commitment', 'add_session', 'move_session', 'cancel_session', 'delete_commitment', 'update_rule',
  'add_goal', 'add_reminder', 'delete_reminder', 'set_alerts', 'daily_call',
];

const HORIZON_DAYS = 14;
const MAX_DAYS_AHEAD = 120;
const MAX_REMINDER_DAYS = 366;
const MINUTE = 60_000;

/** A reminder called "my schedule" or "aaj ka plan" is the one that tells the day. */
export const SCHEDULE_TITLE =
  /^(?:(?:tell|read|me|my|mera|meri|mere|the|daily|morning|evening|today'?s|tomorrow'?s|aaj|kal|ka|ki|full|poora|pura|whole|batao|sunao)\s+)*(?:schedule|plan|agenda|time ?table|day)(?:\s+(?:call|reminder|batao|batana|sunao|sunana|for (?:today|the day)|of the day))*$/i;

interface Slot {
  start: Date;
  end: Date;
}

interface Draft {
  action: ResolvedAction;
  /** Time this action holds once applied. */
  slots: Slot[];
  /** Blocks this action releases, for actions applied after it. */
  frees: string[];
  /** Blocks ignored for this action's own check (the session being moved, …). */
  ownIgnore: string[];
  /** Apply order, mirrored by assistant_apply(): frees, moves, rhythms, adds. */
  tier: number;
}

const TIER: Record<ActionType, number> = {
  cancel_session: 0,
  delete_commitment: 0,
  delete_reminder: 0,
  move_session: 1,
  update_rule: 2,
  add_session: 3,
  add_commitment: 3,
  add_goal: 3,
  add_reminder: 3,
  set_alerts: 3,
  show_schedule: 9,
  start_now: 9,
  clarify: 9,
  none: 9,
};

export interface ResolveInput {
  state: AppState;
  now: Date;
}

class Resolver {
  readonly today: string;

  constructor(private readonly input: ResolveInput, private readonly language: Plan['reply_language']) {
    this.today = localDate(input.now, this.tz);
  }

  get tz() {
    return this.input.state.profile.timezone;
  }
  get now() {
    return this.input.now;
  }
  get state() {
    return this.input.state;
  }

  /** A question or an option as they read it. */
  pick([en, romanUrdu, urdu]: Question): string {
    return this.language === 'en' ? en : this.language === 'ur' ? urdu : romanUrdu;
  }

  // ── lookups (ids from the model are only trusted if they exist in the user's data)
  goal(ref?: string): Goal | undefined {
    if (!ref) return undefined;
    const key = ref.trim().toLowerCase();
    return this.state.goals.find((g) => g.id === ref) ?? this.state.goals.find((g) => g.title.toLowerCase() === key);
  }

  session(ref?: string): Block | undefined {
    if (!ref) return undefined;
    return this.state.blocks.find((b) => b.id === ref && b.kind === 'session');
  }

  /** A commitment on one day (moved ones are looked up by the day they belong to). */
  occurrence(c: Commitment, date: string): Block | undefined {
    return this.state.blocks.find((b) =>
      b.commitment_id === c.id && b.status !== 'cancelled' && localDate(b.slot_start ?? b.starts_at, this.tz) === date
    );
  }

  /** The next days a commitment is on, to pick from. */
  nextDays(c: Commitment): string[] {
    return this.state.blocks
      .filter((b) => b.commitment_id === c.id && occupies(b) && new Date(b.ends_at) > this.now)
      .sort((x, y) => x.starts_at.localeCompare(y.starts_at))
      .slice(0, 3)
      .map((b) => dayLabel(localDate(b.starts_at, this.tz)));
  }

  commitment(ref?: string): Commitment | undefined {
    if (!ref) return undefined;
    const key = ref.trim().toLowerCase();
    return (
      this.state.commitments.find((c) => c.id === ref) ??
      this.state.commitments.find((c) => c.title.toLowerCase() === key)
    );
  }

  reminder(ref?: string): Reminder | undefined {
    if (!ref) return undefined;
    const key = ref.trim().toLowerCase();
    return this.state.reminders.find((r) => r.id === ref) ?? this.state.reminders.find((r) => r.title.toLowerCase() === key);
  }

  // ── formatting in the user's zone
  range(start: Date | string, end: Date | string): string {
    return `${localTime(start, this.tz)}–${localTime(end, this.tz)}`;
  }

  whenOne(start: Date | string, end: Date | string): string {
    return `${dayLabel(localDate(start, this.tz))} · ${this.range(start, end)}`;
  }

  shortWhen(start: Date | string): string {
    return `${WEEKDAYS_SHORT[weekdayOf(localDate(start, this.tz))]} ${localTime(start, this.tz)}`;
  }

  slotAt(date: string, time: string, minutes: number): Slot {
    const start = localToUtc(`${date}T${time}`, this.tz);
    return { start, end: addMinutes(start, minutes) };
  }

  upcomingSessions(limit: number): Block[] {
    return this.state.blocks
      .filter((b) => b.kind === 'session' && occupies(b) && new Date(b.ends_at) > this.now && b.status !== 'done')
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .slice(0, limit);
  }

  sessionOption(b: Block): string {
    return `${shorten(b.title, 22)} · ${this.shortWhen(b.starts_at)}`.slice(0, 40);
  }

  // ── one draft per action
  draft(a: PlanAction, index: number): Draft {
    const base: ResolvedAction = {
      index,
      type: a.type,
      status: 'ok',
      summary: a.summary || defaultSummary(a),
    };
    const draft: Draft = { action: base, slots: [], frees: [], ownIgnore: [], tier: TIER[a.type] };
    const ask = (question: Question, options: string[] = []): Draft => {
      draft.action = {
        ...base,
        status: 'needs_answer',
        question: this.pick(question),
        ...(this.language === 'en' ? {} : { question_tts: question[2] }),
        options: options.slice(0, 3),
      };
      draft.slots = [];
      draft.frees = [];
      return draft;
    };
    const reject = (note: string): Draft => {
      draft.action = { ...base, status: 'invalid', note };
      draft.slots = [];
      draft.frees = [];
      return draft;
    };

    switch (a.type) {
      case 'clarify':
        // the model's own question is in their language already; its voice line is reply_tts
        draft.action = { ...base, status: 'needs_answer', question: a.question || this.pick(ASK.more), options: a.options ?? [] };
        return draft;

      case 'none':
        draft.action = { ...base, status: 'info' };
        return draft;

      case 'add_commitment': {
        const title = a.title || stripVerb(a.summary) || (a.focus ? 'Deep work' : '');
        if (!title) return ask(ASK.name);
        const extras = { ...(a.focus ? { focus: true } : {}), ...alertsOf(a) };
        const alerts = alertsText(a);
        if (!a.start_local) return ask(ASK.when(title));
        const date = a.start_local.slice(0, 10);
        const time = a.start_local.slice(11, 16);
        const minutes = a.duration_min ?? 60;
        const repeat = a.repeat_weekdays ?? [];
        if (daysBetween(this.today, date) > MAX_DAYS_AHEAD) return reject('That is more than 120 days away.');

        if (repeat.length > 0) {
          const from = date < this.today ? this.today : date;
          const occurrences: Slot[] = [];
          let first: Slot | undefined;
          for (let i = 0; i < 7 + HORIZON_DAYS && !first; i++) {
            const d = addDays(from, i);
            if (!repeat.includes(weekdayOf(d))) continue;
            const s = this.slotAt(d, time, minutes);
            if (s.end > this.now) first = s;
          }
          for (let i = 0; i < HORIZON_DAYS; i++) {
            const d = addDays(this.today, i);
            if (d < from || !repeat.includes(weekdayOf(d))) continue;
            const s = this.slotAt(d, time, minutes);
            if (s.end > this.now) occurrences.push(s);
          }
          const shown = first ?? this.slotAt(from, time, minutes);
          draft.slots = occurrences;
          draft.action = {
            ...base,
            ...extras,
            title,
            local_date: from,
            local_start_time: time,
            duration_min: minutes,
            repeat_weekdays: repeat,
            starts_at: shown.start.toISOString(),
            ends_at: shown.end.toISOString(),
            when: `${daysText(repeat)} · ${this.range(shown.start, shown.end)}` +
              (first ? ` · from ${dayLabel(localDate(first.start, this.tz))}` : '') + (alerts ? ` · ${alerts}` : ''),
            done_label: `${title}, added ${this.shortWhen(shown.start)}`,
          };
          return draft;
        }

        const slot = this.slotAt(date, time, minutes);
        if (slot.end <= this.now) {
          return ask(ASK.whenPassed(title), [this.tomorrow(time)]);
        }
        draft.slots = [slot];
        draft.action = {
          ...base,
          ...extras,
          title,
          local_date: date,
          local_start_time: time,
          duration_min: minutes,
          repeat_weekdays: [],
          starts_at: slot.start.toISOString(),
          ends_at: slot.end.toISOString(),
          when: this.whenOne(slot.start, slot.end) + (alerts ? ` · ${alerts}` : ''),
          done_label: `${title}, added ${this.shortWhen(slot.start)}`,
        };
        return draft;
      }

      case 'add_session': {
        const goal = this.goal(a.goal_id);
        if (!goal) {
          return ask(ASK.sessionGoal, this.state.goals.filter((g) => g.status === 'active').map((g) => shorten(g.title, 40)));
        }
        if (!a.start_local) return ask(ASK.when(shorten(goal.title, 40)));
        const date = a.start_local.slice(0, 10);
        if (daysBetween(this.today, date) > MAX_DAYS_AHEAD) return reject('That is more than 120 days away.');
        const minutes = Math.min(480, Math.max(10, a.duration_min ?? goal.rule?.duration_min ?? 60));
        const slot = this.slotAt(date, a.start_local.slice(11, 16), minutes);
        if (slot.end <= this.now) {
          return ask(ASK.whenPassed(shorten(goal.title, 40)), [this.tomorrow(a.start_local.slice(11, 16))]);
        }
        draft.slots = [slot];
        draft.action = {
          ...base,
          ...alertsOf(a),
          title: goal.title,
          goal_id: goal.id,
          duration_min: minutes,
          starts_at: slot.start.toISOString(),
          ends_at: slot.end.toISOString(),
          when: [this.whenOne(slot.start, slot.end), alertsText(a)].filter(Boolean).join(' · '),
          done_label: `${goal.title}, added ${this.shortWhen(slot.start)}`,
        };
        return draft;
      }

      case 'move_session': {
        let s = this.session(a.session_id);
        const c = s ? undefined : this.commitment(a.commitment_id) ?? this.commitment(a.session_id);
        if (c) {
          // the day it is on now; without one, the day it moves within ("class at 4 tomorrow")
          const day = a.from_date ?? c.one_off_date ?? a.start_local?.slice(0, 10);
          s = day ? this.occurrence(c, day) : undefined;
          if (!s) return a.from_date ? reject(this.notOn(c, a.from_date)) : ask(ASK.whichMoveOf(shorten(c.title, 60)), this.nextDays(c));
        }
        if (!s) return ask(ASK.whichMove, this.upcomingSessions(3).map((b) => this.sessionOption(b)));
        if (s.status === 'done' || s.status === 'cancelled' || s.status === 'skipped') {
          return reject(`That one is already ${s.status}.`);
        }
        if (!a.start_local) return ask(ASK.moveTo(shorten(s.title, 40)));
        const date = a.start_local.slice(0, 10);
        if (daysBetween(this.today, date) > MAX_DAYS_AHEAD) return reject('That is more than 120 days away.');
        const before = minutesBetween(s.starts_at, s.ends_at);
        const minutes = a.duration_min ?? before;
        const slot = this.slotAt(date, a.start_local.slice(11, 16), minutes);
        if (slot.end <= this.now) return ask(ASK.moveToPassed, [this.tomorrow(a.start_local.slice(11, 16))]);
        draft.slots = [slot];
        draft.frees = [s.id];
        draft.ownIgnore = [s.id];
        draft.action = {
          ...base,
          title: s.title,
          session_id: s.id,
          goal_id: s.goal_id ?? undefined,
          duration_min: minutes,
          starts_at: slot.start.toISOString(),
          ends_at: slot.end.toISOString(),
          from_starts_at: s.starts_at,
          from_ends_at: s.ends_at,
          when: `${this.dayTime(s.starts_at)} → ${this.dayTime(slot.start)}${minutes === before ? '' : ` · ${lengthText(minutes)}`}`,
          done_label: `${s.title}, moved ${this.shortWhen(slot.start)}`,
        };
        return draft;
      }

      case 'cancel_session': {
        const s = this.session(a.session_id);
        const c = s ? undefined : this.commitment(a.commitment_id) ?? this.commitment(a.session_id);
        if (c) return this.draft({ ...a, type: 'delete_commitment', commitment_id: c.id, scope: a.scope ?? 'one' }, index);
        if (!s) return ask(ASK.whichCancel, this.upcomingSessions(3).map((b) => this.sessionOption(b)));
        if (s.status === 'done' || s.status === 'cancelled' || s.status === 'skipped') {
          return reject(`That session is already ${s.status}.`);
        }
        draft.frees = [s.id];
        draft.action = {
          ...base,
          title: s.title,
          session_id: s.id,
          goal_id: s.goal_id ?? undefined,
          starts_at: s.starts_at,
          ends_at: s.ends_at,
          when: this.whenOne(s.starts_at, s.ends_at),
          note: `Frees ${this.shortWhen(s.starts_at)}.`,
          done_label: `${s.title}, cancelled ${this.shortWhen(s.starts_at)}`,
        };
        return draft;
      }

      case 'delete_commitment': {
        const c = this.commitment(a.commitment_id);
        if (!c) {
          return ask(ASK.whichRemove, this.state.commitments.map((x) => shorten(x.title, 40)));
        }
        const occurrences = this.state.blocks.filter((b) => b.commitment_id === c.id);
        const day = a.start_local?.slice(0, 10) ?? a.from_date;
        const scope = c.one_off_date ? 'series' : (a.scope ?? (day ? 'one' : 'series'));
        if (scope === 'one') {
          if (!day) return ask(ASK.whichRemoveOf(shorten(c.title, 60)), this.nextDays(c));
          const occ = this.occurrence(c, day);
          if (!occ) return reject(this.notOn(c, day));
          draft.frees = [occ.id];
          draft.action = {
            ...base,
            title: c.title,
            commitment_id: c.id,
            occurrence_id: occ.id,
            scope: 'one',
            starts_at: occ.starts_at,
            ends_at: occ.ends_at,
            when: this.whenOne(occ.starts_at, occ.ends_at),
            note: 'Only this one. The rest stay.',
            done_label: `${c.title}, removed ${dayLabel(day)}`,
          };
          return draft;
        }
        draft.frees = occurrences.map((b) => b.id);
        draft.action = {
          ...base,
          title: c.title,
          commitment_id: c.id,
          scope: 'series',
          when: c.one_off_date
            ? `${dayLabel(c.one_off_date)} · ${hhmm(c.start_time)}`
            : `${daysText(c.weekdays)} · ${hhmm(c.start_time)}`,
          note: c.one_off_date ? 'Removes it.' : 'Removes it from every week.',
          done_label: `${c.title}, removed`,
        };
        return draft;
      }

      case 'update_rule': {
        const goal = this.goal(a.goal_id);
        const c = goal ? undefined : this.commitment(a.commitment_id) ?? this.commitment(a.goal_id);
        if (!goal && !c) {
          const weekly = this.state.commitments.filter((x) => !x.one_off_date);
          return ask(ASK.whichRhythm, [...this.state.goals.filter((g) => g.rule), ...weekly].map((x) => shorten(x.title, 40)));
        }
        const r = a.rule ?? {};
        if (r.weekdays === undefined && r.start_time === undefined && r.duration_min === undefined) return ask(ASK.whatChanges);
        if (c?.one_off_date) {
          // it has no rhythm: another time or length for its one day
          const start_local = `${c.one_off_date}T${r.start_time ?? hhmm(c.start_time)}`;
          return this.draft({ ...a, type: 'move_session', session_id: undefined, commitment_id: c.id, from_date: c.one_off_date, start_local, duration_min: r.duration_min }, index);
        }
        const now = c ?? goal?.rule;
        if (!now) return reject('That goal has no weekly rhythm yet.');
        const rule: ResolvedRule = {
          weekdays: r.weekdays ?? now.weekdays,
          start_time: r.start_time ?? hhmm(now.start_time),
          duration_min: r.duration_min ?? now.duration_min,
        };
        // Mirrors regenerate_goal() and save_commitment(): coming sessions are booked anew, and
        // a day that keeps one (moved, done, running) gets no second.
        const mine = this.state.blocks.filter((b) => (c ? b.commitment_id === c.id : b.goal_id === goal?.id));
        const replaced = new Set(
          mine.filter((b) => (c ? (b.status === 'planned' || b.status === 'snoozed') && new Date(b.starts_at) > this.now : regenerable(b, this.now)))
            .map((b) => b.id),
        );
        const keptDays = new Set(mine.filter((b) => b.slot_start && !replaced.has(b.id)).map((b) => localDate(b.slot_start as string, this.tz)));
        if (c) draft.slots = this.weekly(rule, { from: c.starts_on, skip: keptDays, running: true });
        else if (goal?.status === 'active') draft.slots = this.weekly(rule, { from: goal.start_date, until: goal.deadline, skip: keptDays });
        draft.frees = [...replaced];
        draft.ownIgnore = [...replaced];
        const title = (c ?? goal)!.title;
        draft.action = {
          ...base,
          title,
          ...(c ? { commitment_id: c.id } : { goal_id: goal!.id }),
          rule,
          when: `${daysText(rule.weekdays)} · ${rule.start_time} · ${lengthText(rule.duration_min)}`,
          done_label: `${title}, new rhythm`,
        };
        return draft;
      }

      case 'add_goal': {
        const title = a.title || stripVerb(a.summary);
        if (!title) return ask(ASK.goalName);
        if (this.state.goals.some((g) => g.status !== 'done' && g.title.toLowerCase() === title.toLowerCase())) {
          return reject('You already have a goal with that name.');
        }
        const name = shorten(title, 60);
        const deadline = a.until_date;
        if (!deadline || deadline <= this.today) {
          return ask(ASK.goalBy(name), [OPTION.twoWeeks, OPTION.oneMonth, OPTION.threeMonths].map((o) => this.pick(o)));
        }
        const start = a.from_date && a.from_date > this.today ? a.from_date : undefined;
        const weekdays = a.rule?.weekdays ?? (a.repeat_weekdays?.length ? a.repeat_weekdays : undefined);
        const time = a.rule?.start_time ?? (a.start_local && !a.start_local.endsWith('T00:00') ? a.start_local.slice(11, 16) : undefined);
        const duration_min = Math.min(480, Math.max(10, a.rule?.duration_min ?? a.duration_min ?? 60));
        if (!weekdays || !time) return ask(ASK.goalDays(name), this.freeRhythms(duration_min, weekdays, time, start));
        if (!this.anyDay(weekdays, start ?? this.today, deadline)) return ask(ASK.goalNoDay(name), this.freeRhythms(duration_min, undefined, time, start));
        const rule: ResolvedRule = { weekdays, start_time: time, duration_min };
        draft.slots = this.weekly(rule, { from: start, until: deadline });
        draft.action = {
          ...base,
          title,
          ...(start ? { start_date: start } : {}),
          deadline,
          rule,
          when: `${daysText(weekdays)} · ${time} · ${lengthText(duration_min)}${start ? ` · from ${dayLabel(start)}` : ''} · until ${dateText(deadline, this.today)}`,
          done_label: `${title}, new goal`,
        };
        return draft;
      }

      case 'add_reminder': {
        const about = a.title && !SCHEDULE_TITLE.test(a.title) ? 'note' : 'schedule';
        const title = about === 'note' ? a.title! : 'My schedule';
        // "Call me at 5" rings at 5. "Remind me" is the usual: a notification and then a call, before it.
        const exact = a.mode === 'call';
        const mode = a.mode === 'notify' || (!exact && a.call_lead_min === 0) ? 'notify' : 'call';
        const call = mode === 'call';
        const alerts = about === 'schedule' ? {} : alertsOf({
          lead_min: a.lead_min ?? (exact ? 0 : undefined),
          call_lead_min: call ? a.call_lead_min ?? (exact ? 0 : undefined) : undefined,
        });
        const info = { about, mode, title, ...alerts } as const;
        const repeat = a.repeat_weekdays ?? [];
        const callNow = (): Draft => {
          draft.action = {
            ...base,
            type: 'call_now',
            status: 'info',
            about,
            mode,
            title,
            ...(a.from_date && a.from_date > this.today ? { local_date: a.from_date } : {}),
            when: 'Now',
            note: 'Your phone rings in a moment.',
          };
          draft.tier = 9;
          return draft;
        };
        if (!a.start_local) {
          // "call me and tell me my schedule": right away
          if (about === 'schedule' && call && !repeat.length) return callNow();
          return ask(exact ? ASK.callWhen : ASK.remindWhen);
        }
        let date = a.start_local.slice(0, 10);
        let time = a.start_local.slice(11, 16);

        if (repeat.length === 7 && about === 'schedule' && call) {
          const usual = this.state.profile.daily_call_at;
          if (usual && hhmm(usual) === time) return reject(`You already have a daily call at ${time}.`);
          draft.action = {
            ...base,
            ...info,
            type: 'daily_call',
            title: 'Daily call',
            local_start_time: time,
            when: `Every day · ${time}`,
            note: usual ? `Instead of ${hhmm(usual)}. It reads out your day.` : 'Rings like a call and reads out your day.',
            done_label: `Daily call at ${time}`,
          };
          return draft;
        }

        if (!repeat.length) {
          if (daysBetween(this.today, date) > MAX_REMINDER_DAYS) return reject('That is more than a year away.');
          const at = localToUtc(`${date}T${time}`, this.tz);
          if (at.getTime() < this.now.getTime() - 2 * MINUTE) return ask(exact ? ASK.callPassed : ASK.remindPassed, [this.tomorrow(time)]);
          if (at.getTime() < this.now.getTime() + MINUTE) {
            if (about === 'schedule' && call) return callNow();
            // "now": the next full minute that is still ahead once this is saved
            const soon = new Date(Math.ceil((this.now.getTime() + MINUTE) / MINUTE) * MINUTE);
            date = localDate(soon, this.tz);
            time = localTime(soon, this.tz);
          }
        }
        const days = repeat.join();
        const known = this.state.reminders.some((r) =>
          r.enabled && r.about === about && r.mode === mode && hhmm(r.at_time) === time &&
          (r.lead_min ?? undefined) === alerts.lead_min && (r.call_lead_min ?? undefined) === alerts.call_lead_min &&
          r.title.toLowerCase() === title.toLowerCase() && (r.on_date ? !days && r.on_date === date : [...r.weekdays].sort().join() === days)
        );
        if (known) return reject('You already have that one.');
        const ahead = repeat.length ? Infinity : minutesBetween(this.now, localToUtc(`${date}T${time}`, this.tz));
        const how = !call ? 'notification ' : exact || about === 'schedule' ? 'call ' : 'reminder ';
        draft.action = {
          ...base,
          ...info,
          local_date: date,
          local_start_time: time,
          repeat_weekdays: repeat,
          when: `${repeat.length ? daysText(repeat) : dayLabel(date)} · ${time}`,
          note: about === 'note'
            ? this.alertLine(mode, alerts, ahead)
            : call ? 'Rings like a call and reads out your day.' : 'A notification with your day.',
          done_label: `${title}, ${how}${repeat.length ? daysText(repeat).replace(/^./, (x) => x.toLowerCase()) : WEEKDAYS_SHORT[weekdayOf(date)]} ${time}`,
        };
        return draft;
      }

      case 'delete_reminder': {
        const daily = this.state.profile.daily_call_at;
        const r = this.reminder(a.reminder_id) ?? this.reminder(a.title);
        if (a.reminder_id === DAILY_CALL || (!r && a.title && SCHEDULE_TITLE.test(a.title))) {
          if (!daily) return reject('The daily call is already off.');
          draft.action = {
            ...base,
            type: 'daily_call',
            title: 'Daily call',
            when: `Every day · ${hhmm(daily)}`,
            note: 'Stops it.',
            done_label: 'Daily call, off',
          };
          return draft;
        }
        if (!r) {
          const all = this.state.reminders.filter((x) => x.enabled).map((x) => shorten(x.title, 40));
          if (!all.length && !daily) return reject('You have no reminders.');
          return ask(ASK.whichReminder, [...(daily ? [this.pick(OPTION.dailyCall)] : []), ...all]);
        }
        draft.action = {
          ...base,
          title: r.title,
          reminder_id: r.id,
          mode: r.mode,
          about: r.about,
          when: `${r.on_date ? dayLabel(r.on_date) : daysText(r.weekdays)} · ${hhmm(r.at_time)}`,
          note: 'Stops it.',
          done_label: `${r.title}, no more reminders`,
        };
        return draft;
      }

      case 'set_alerts': {
        if (a.lead_min === undefined && a.call_lead_min === undefined) {
          return ask(ASK.howLongBefore, [OPTION.notify30, OPTION.call15, OPTION.noCalls].map((o) => this.pick(o)));
        }
        const { profile } = this.state;
        const wantsCall = (a.call_lead_min ?? 0) > 0;
        const when = alertsText(a);
        const c = this.commitment(a.commitment_id) ?? this.commitment(a.session_id) ?? this.commitment(a.goal_id);
        // one day of a commitment ("don't call me before tomorrow's class")
        const one = c && a.from_date ? this.occurrence(c, a.from_date) : this.session(a.session_id);
        if (c && a.from_date && !one) return reject(this.notOn(c, a.from_date));
        const goal = one || c ? undefined : this.goal(a.goal_id);
        const of = one ?? c ?? goal;
        if (!of) {
          if (a.session_id || a.goal_id || a.commitment_id) return ask(ASK.whichAlerts, this.upcomingSessions(3).map((b) => this.sessionOption(b)));
          // their own times win, so say who keeps them
          const own = [...this.state.goals.filter((g) => g.status === 'active').map((g) => ({ title: g.title, ...g.rule })), ...this.state.commitments]
            .filter((x) => (a.lead_min !== undefined && x.lead_min != null) || (a.call_lead_min !== undefined && x.call_lead_min != null))
            .map((x) => x.title);
          draft.action = {
            ...base,
            ...alertsOf(a),
            title: 'Everything',
            when,
            note: own.length
              ? `${own.length > 2 ? `${own.length} things` : own.join(' and ')} ${own.length === 1 ? 'keeps its' : 'keep their'} own times.`
              : wantsCall && profile.call_for === 'focus' ? 'Calls ring for focus sessions only, as in Settings.' : 'For everything on your plan.',
            done_label: `Everything: ${when}`,
          };
          return draft;
        }
        if (goal && !goal.rule) return reject('That goal has no weekly rhythm yet.');
        const focus = goal !== undefined || (one ? one.kind === 'session' : c?.focus === true);
        const quiet = wantsCall && (profile.call_for === 'off' || (profile.call_for === 'focus' && !focus));
        draft.action = {
          ...base,
          ...alertsOf(a),
          title: of.title,
          ...(one ? { session_id: one.id } : c ? { commitment_id: c.id } : { goal_id: of.id }),
          when: one ? `${this.dayTime(one.starts_at)} · ${when}` : when,
          note: quiet
            ? `Calls are ${profile.call_for === 'off' ? 'off' : 'for focus sessions only'} in Settings: change that for this one to ring.`
            : one ? 'Only this one.' : 'Every time.',
          done_label: `${of.title}: ${when}`,
        };
        return draft;
      }

      case 'show_schedule': {
        const day = a.start_local?.slice(0, 10) ?? a.from_date ?? this.today;
        const last = addDays(this.today, HORIZON_DAYS - 1);
        if (day > last) return reject('Your plan is worked out 2 weeks ahead. That day is later.');
        const from = day < addDays(this.today, -7) ? addDays(this.today, -7) : day;
        const until = a.until_date && a.until_date > from ? (a.until_date < last ? a.until_date : last) : undefined;
        draft.action = {
          ...base,
          status: 'info',
          local_date: from,
          ...(until && until > from ? { until_date: until } : {}),
          when: until && until > from ? `${dayLabel(from)} – ${dayLabel(until)}` : dayLabel(from),
        };
        return draft;
      }

      case 'start_now': {
        const canStart = (b: Block) =>
          b.status === 'in_progress' ||
          ((b.status === 'planned' || b.status === 'snoozed') && new Date(b.ends_at) > this.now && localDate(b.starts_at, this.tz) === this.today);
        const named = this.session(a.session_id);
        const goal = this.goal(a.goal_id ?? named?.goal_id ?? undefined) ?? this.goal(a.title);
        const s = named && canStart(named) ? named : goal && this.upcomingSessions(20).find((b) => b.goal_id === goal.id && canStart(b));
        const title = s?.title ?? goal?.title ?? a.title;
        draft.action = {
          ...base,
          status: 'info',
          ...(title ? { title } : {}),
          ...(s ? { session_id: s.id } : {}),
          ...(goal ? { goal_id: goal.id } : {}),
          ...(a.duration_min ? { duration_min: Math.min(480, a.duration_min) } : {}),
          when: s ? this.whenOne(s.starts_at, s.ends_at) : 'Now',
        };
        return draft;
      }
    }
  }

  /** "Notification 30 min before, call 15 min before": what is still to come when it is this many minutes away. */
  alertLine(mode: 'call' | 'notify', own: Alerts, ahead: number): string {
    const { profile } = this.state;
    const usual = profile.call_for === 'all' && profile.default_call_min > 0 ? profile.default_call_min : null;
    const lead = own.lead_min ?? profile.default_lead_min;
    const call = mode === 'call' ? own.call_lead_min ?? usual : null;
    const parts = [
      ...(lead && lead < ahead ? [{ minutes: lead, text: `notification ${lengthText(lead)} before` }] : []),
      ...(call && call < ahead ? [{ minutes: call, text: `call ${lengthText(call)} before` }] : []),
    ].sort((x, y) => y.minutes - x.minutes).map((x) => x.text);
    if (call !== null && (call === 0 || call >= ahead)) parts.push('call at its time');
    const line = parts.join(', ') || 'notification at its time';
    return line[0].toUpperCase() + line.slice(1);
  }

  /** "Tomorrow 19:00", as an answer to tap. */
  tomorrow(time: string): string {
    return `${this.pick(OPTION.tomorrow)} ${time}`;
  }

  notOn(c: Commitment, date: string): string {
    return date > addDays(this.today, HORIZON_DAYS - 1)
      ? 'Your plan is worked out 2 weeks ahead. That day is later.'
      : `There is no ${c.title} on ${dayLabel(date)}.`;
  }

  /** The times a weekly rhythm takes in the next 2 weeks, as the database books them. */
  weekly(
    rule: ResolvedRule,
    { from, until, skip, running = false }: { from?: string | null; until?: string; skip?: Set<string>; running?: boolean } = {},
  ): Slot[] {
    const slots: Slot[] = [];
    for (let i = 0; i < HORIZON_DAYS; i++) {
      const d = addDays(this.today, i);
      if (until && d > until) break;
      if ((from && d < from) || !rule.weekdays.includes(weekdayOf(d)) || skip?.has(d)) continue;
      const s = this.slotAt(d, rule.start_time, rule.duration_min);
      if ((running ? s.end : s.start) > this.now) slots.push(s);
    }
    return slots;
  }

  /** Is there one of these days from `from` to `until`? */
  anyDay(weekdays: number[], from: string, until: string): boolean {
    for (let i = 0; i < 7; i++) {
      const d = addDays(from, i);
      if (d <= until && weekdays.includes(weekdayOf(d))) return true;
    }
    return false;
  }

  /** Up to 3 rhythms that are free on every one of their days, to pick from. */
  freeRhythms(minutes: number, days?: number[], time?: string, from?: string): string[] {
    const busy = this.state.blocks.filter((b) => occupies(b) && b.status !== 'done').map((b) => [Date.parse(b.starts_at), Date.parse(b.ends_at)]);
    const free = (weekdays: number[], start_time: string) =>
      this.weekly({ weekdays, start_time, duration_min: minutes }, { from }).every((s) =>
        busy.every(([start, end]) => end <= s.start.getTime() || start >= s.end.getTime())
      );
    const times = time ? [time] : ['20:00', '19:00', '21:00', '18:00', '17:00', '07:00', '16:00', '15:00', '10:00'];
    const options: string[] = [];
    if (days) {
      for (const t of times) if (options.length < 3 && free(days, t)) options.push(this.rhythm(days, t));
    } else {
      for (const pattern of [[1, 3, 5], [1, 2, 3, 4, 5], [0, 1, 2, 3, 4, 5, 6]]) {
        const t = times.find((x) => free(pattern, x));
        if (t) options.push(this.rhythm(pattern, t));
      }
    }
    return options;
  }

  private rhythm(days: number[], time: string): string {
    const named = days.length === 7 ? this.pick(OPTION.everyDay) : days.join() === '1,2,3,4,5' ? this.pick(OPTION.weekdays) : '';
    return `${named || days.map((d) => this.pick(OPTION.days[d])).join(', ')} ${time}`.slice(0, 60);
  }

  dayTime(start: Date | string): string {
    const d = localDate(start, this.tz);
    return `${WEEKDAYS_SHORT[weekdayOf(d)]} ${Number(d.slice(8, 10))} · ${localTime(start, this.tz)}`;
  }

  /** What else holds time on that local day, after this plan (for the "free" notes). */
  dayItems(date: string, ignore: Set<string>, drafts: Draft[], self: Draft): { title: string; start: Date; end: Date }[] {
    const items = this.state.blocks
      .filter((b) => occupies(b) && !ignore.has(b.id) && localDate(b.starts_at, this.tz) === date)
      .map((b) => ({ title: b.title, start: new Date(b.starts_at), end: new Date(b.ends_at) }));
    for (const d of drafts) {
      if (d === self || d.action.status !== 'ok') continue;
      for (const s of d.slots) {
        if (localDate(s.start, this.tz) === date) items.push({ title: d.action.title ?? d.action.summary, start: s.start, end: s.end });
      }
    }
    return items;
  }

  freeNote(slot: Slot, items: { title: string; start: Date; end: Date }[]): string {
    const before = items.find((i) => Math.abs(i.end.getTime() - slot.start.getTime()) < 60_000);
    if (before) return `Free. Starts right after ${before.title}.`;
    const after = items.find((i) => Math.abs(i.start.getTime() - slot.end.getTime()) < 60_000);
    if (after) return `Free. Ends right before ${after.title}.`;
    const date = localDate(slot.start, this.tz);
    const part = partOfDay(localTime(slot.start, this.tz));
    const samePart = items.some((i) => partOfDay(localTime(i.start, this.tz)) === part);
    if (!samePart) return `${WEEKDAYS_LONG[weekdayOf(date)]} ${part} is free.`;
    return 'Free.';
  }
}

/** Resolve and check a plan. `db` runs check_slots() as the user. */
export async function resolvePlan(plan: Plan, input: ResolveInput, db: Pick<Db, 'rpc'>): Promise<ResolvedAction[]> {
  const r = new Resolver(input, plan.reply_language);
  const drafts = plan.actions.map((a, i) => r.draft(a, i));

  const isEarlier = (x: Draft, y: Draft) => x.tier < y.tier || (x.tier === y.tier && x.action.index < y.action.index);
  const ignoreFor = (d: Draft): Set<string> => {
    const ids = new Set(d.ownIgnore);
    for (const other of drafts) {
      if (other !== d && other.action.status === 'ok' && isEarlier(other, d)) other.frees.forEach((id) => ids.add(id));
    }
    return ids;
  };

  // Walk the plan in apply order, so each action is checked against the calendar as it
  // will be at that moment: earlier cancels and moves have freed their time, earlier
  // adds hold theirs. One check_slots() call per action, run as the user.
  const ordered = [...drafts].sort((x, y) => x.tier - y.tier || x.action.index - y.action.index);
  const taken: { slot: Slot; draft: Draft }[] = [];
  for (const d of ordered) {
    if (d.action.status !== 'ok' || d.slots.length === 0) continue;

    const rows = await db.rpc<{ index: number; clash: Clash | null }[]>('check_slots', {
      p_slots: d.slots.map((s) => ({ starts_at: s.start.toISOString(), ends_at: s.end.toISOString() })),
      p_ignore_ids: [...ignoreFor(d)],
    });
    const hit = rows.find((row) => row.clash)?.clash;
    if (hit) {
      d.action = {
        ...d.action,
        status: 'clash',
        clash: hit,
        note: `That time is taken. ${r.shortWhen(hit.starts_at)}–${localTime(hit.ends_at, r.tz)} is ${hit.title}.`,
      };
      continue;
    }

    const overlap = d.slots
      .map((s) => taken.find((t) => t.slot.start < s.end && s.start < t.slot.end))
      .find(Boolean);
    if (overlap) {
      const other = overlap.draft.action;
      d.action = {
        ...d.action,
        status: 'clash',
        clash: {
          id: null,
          title: other.title ?? other.summary,
          kind: other.type === 'add_commitment' ? 'commitment' : 'session',
          starts_at: overlap.slot.start.toISOString(),
          ends_at: overlap.slot.end.toISOString(),
        },
        note: `Overlaps "${other.summary}" in this same request.`,
      };
      continue;
    }
    d.slots.forEach((slot) => taken.push({ slot, draft: d }));
  }

  // Notes for the actions that passed.
  for (const d of drafts) {
    const a = d.action;
    if (a.status !== 'ok' || a.note) continue;
    if (a.type === 'update_rule') {
      const n = d.slots.length;
      a.note = n === 0 ? 'Nothing new in the next 2 weeks.' : `${n} ${a.commitment_id ? 'time' : 'session'}${n === 1 ? '' : 's'} in the next 2 weeks, all free.`;
    } else if (a.type === 'add_goal') {
      const n = d.slots.length;
      a.note = n === 0 ? 'Its first session is more than 2 weeks away.' : `${n} session${n === 1 ? '' : 's'} in the next 2 weeks, all free.`;
    } else if (d.slots.length > 1) {
      a.note = 'No clashes in the next 2 weeks.';
    } else if (d.slots.length === 1) {
      const slot = d.slots[0];
      a.note = r.freeNote(slot, r.dayItems(localDate(slot.start, r.tz), ignoreFor(d), drafts, d));
    }
  }

  return drafts.sort((x, y) => x.action.index - y.action.index).map((d) => d.action);
}

export function isAutoApplicable(actions: ResolvedAction[]): boolean {
  const changes = actions.filter((a) => MUTATING_TYPES.includes(a.type));
  return changes.length > 0 && actions.every((a) => a.status === 'ok' || a.status === 'info');
}

// ── small helpers
function daysText(days: number[]): string {
  const set = [...new Set(days)].sort((a, b) => a - b);
  if (set.length === 7) return 'Every day';
  if (set.join(',') === '1,2,3,4,5') return 'Weekdays';
  if (set.join(',') === '0,6') return 'Weekends';
  return `Every ${set.map((d) => WEEKDAYS_SHORT[d]).join(', ')}`;
}

/** "45 min", "1 h 30 min" */
function lengthText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h} h` : '', m || !h ? `${m} min` : ''].filter(Boolean).join(' ');
}

/** "Fri 15 Jan", with the year when it is another one. */
function dateText(date: string, today: string): string {
  return dayLabel(date) + (date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${date.slice(0, 4)}`);
}

type Alerts = Pick<PlanAction, 'lead_min' | 'call_lead_min'>;

/** Only what they asked for: the rest stays as it is (0 switches it off). */
const alertsOf = (a: Alerts) => ({
  ...(a.lead_min !== undefined ? { lead_min: a.lead_min } : {}),
  ...(a.call_lead_min !== undefined ? { call_lead_min: a.call_lead_min } : {}),
});

/** "notification 15 min before · no call" */
const alertsText = ({ lead_min, call_lead_min }: Alerts): string =>
  [
    lead_min === undefined ? '' : lead_min ? `notification ${lengthText(lead_min)} before` : 'no notification',
    call_lead_min === undefined ? '' : call_lead_min ? `call ${lengthText(call_lead_min)} before` : 'no call',
  ].filter(Boolean).join(' · ');

function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function stripVerb(summary: string): string {
  return summary.replace(/^(add|put|block|schedule|book|create|make|set up|start)\s+/i, '').replace(/^(a |the )?(new )?goal:?\s*/i, '').trim();
}

function defaultSummary(a: PlanAction): string {
  switch (a.type) {
    case 'add_commitment':
      return `Add ${a.title ?? 'commitment'}`;
    case 'add_session':
      return 'Add a session';
    case 'move_session':
      return 'Move a session';
    case 'cancel_session':
      return 'Cancel a session';
    case 'delete_commitment':
      return 'Remove a commitment';
    case 'update_rule':
      return 'Change the weekly rhythm';
    case 'add_goal':
      return `New goal${a.title ? `: ${a.title}` : ''}`;
    case 'add_reminder':
      return a.mode === 'call' ? 'Call you' : 'Remind you';
    case 'delete_reminder':
      return 'Stop a reminder';
    case 'set_alerts':
      return 'Change the alert times';
    case 'show_schedule':
      return 'Your plan';
    case 'start_now':
      return 'Start focusing';
    case 'clarify':
      return 'Question';
    default:
      return 'Reply';
  }
}
