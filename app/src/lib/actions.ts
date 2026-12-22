// What a change to a session or commitment does, worked out on the phone with the server's
// own rules (block_action in db/api.sql). So a tap counts at once, also without internet; the
// server gets it as soon as it can be reached, with the time it really happened (`at`).

import type { AppState, Block, BlockStatus } from './types';

export type BlockAction = 'start' | 'finish' | 'skip' | 'cancel' | 'snooze' | 'move' | 'extend' | 'restore' | 'alerts' | 'note';

export interface PendingAction {
  id: string;
  block_id: string;
  action: BlockAction;
  body: {
    minutes?: number;
    rating?: number | null;
    note?: string | null;
    reason?: string;
    starts_at?: string;
    ends_at?: string;
    status?: BlockStatus;
    lead_min?: number | null;
    call_lead_min?: number | null;
  };
  /** When it was done, epoch ms. */
  at: number;
}

export type Applied = { state: AppState } | { clash: Block };

const MIN = 60_000;
const ms = (iso: string) => new Date(iso).getTime();
const iso = (time: number) => new Date(time).toISOString();
const clean = (text: string | null | undefined) => (text ?? '').trim().slice(0, 280) || null;

/** The first other thing that holds this time (cancelled and skipped ones don't). */
export function clashAt(blocks: Block[], start: number, end: number, ignore: string): Block | null {
  return blocks.find((b) => b.id !== ignore && b.status !== 'cancelled' && b.status !== 'skipped' && ms(b.starts_at) < end && ms(b.ends_at) > start) ?? null;
}

export function applyAction(state: AppState, a: PendingAction): Applied {
  const b = state.blocks.find((x) => x.id === a.block_id);
  if (!b) return { state };
  const start = ms(b.starts_at);
  const end = ms(b.ends_at);
  const length = end - start;
  const planned = b.planned_min ?? Math.round(length / MIN);
  const busy = (from: number, to: number) => clashAt(state.blocks, from, to, b.id);
  const { body } = a;
  let next: Partial<Block> = {};

  switch (a.action) {
    case 'start': {
      let [from, to] = [start, end];
      if (b.status !== 'in_progress' && Math.abs(a.at - start) > MIN) {
        if (!busy(a.at, a.at + length)) [from, to] = [a.at, a.at + length];
        else if (a.at > start && a.at < end - MIN) from = a.at;
      }
      next = {
        status: 'in_progress', planned_min: planned, starts_at: iso(from), ends_at: iso(to), finished_at: null, minutes_done: null,
        started_at: b.status === 'in_progress' ? (b.started_at ?? iso(a.at)) : iso(a.at),
      };
      break;
    }
    case 'finish': {
      const ran = b.status === 'in_progress' && b.started_at ? Math.min(length / MIN, Math.round((a.at - ms(b.started_at)) / MIN)) : length / MIN;
      next = {
        status: 'done', planned_min: planned, finished_at: iso(a.at),
        minutes_done: Math.round(Math.max(0, Math.min(1440, body.minutes ?? ran))),
        rating: body.rating ?? b.rating,
        note: 'note' in body ? clean(body.note) : b.note,
        ends_at: a.at >= start && a.at < end ? iso(Math.max(a.at, start + 1000)) : b.ends_at,
      };
      break;
    }
    case 'skip':
      next = { status: 'skipped', note: clean(body.reason) };
      break;
    case 'cancel':
      next = { status: 'cancelled' };
      break;
    case 'snooze': {
      const from = Math.max(start, a.at) + (body.minutes ?? 10) * MIN;
      const clash = busy(from, from + length);
      if (clash && end - from < 10 * MIN) return { clash };
      next = { status: 'snoozed', started_at: null, starts_at: iso(from), ends_at: iso(clash ? end : from + length), planned_min: clash ? planned : b.planned_min };
      break;
    }
    case 'move': {
      if (!body.starts_at) return { state };
      const from = ms(body.starts_at);
      const clash = busy(from, from + length);
      if (clash) return { clash };
      next = { status: 'planned', started_at: null, starts_at: iso(from), ends_at: iso(from + length) };
      break;
    }
    case 'extend': {
      const to = end + Math.min(240, Math.max(1, body.minutes ?? 10)) * MIN;
      const clash = busy(end, to);
      if (clash) return { clash };
      next = { ends_at: iso(to), planned_min: planned };
      break;
    }
    case 'restore': {
      const status = body.status ?? 'planned';
      const from = body.starts_at ? ms(body.starts_at) : start;
      const to = body.ends_at ? ms(body.ends_at) : body.starts_at ? from + length : end;
      const clash = status === 'cancelled' || status === 'skipped' ? null : busy(from, to);
      if (clash) return { clash };
      next = {
        status, starts_at: iso(from), ends_at: iso(to),
        minutes_done: status === 'done' ? b.minutes_done : null,
        started_at: status === 'done' || status === 'in_progress' ? b.started_at : null,
        finished_at: status === 'done' ? b.finished_at : null,
      };
      break;
    }
    case 'alerts':
      if (body.lead_min !== undefined) next.lead_min = body.lead_min;
      if (body.call_lead_min !== undefined) next.call_lead_min = body.call_lead_min;
      break;
    case 'note':
      next = { note: clean(body.note) };
      break;
  }

  const after: Block = { ...b, ...next };
  // the goal's totals and the streak follow what was done
  const count = (x: Block) => (x.status === 'done' ? [1, x.minutes_done ?? 0] : [0, 0]);
  const [sessions, minutes] = [count(after)[0] - count(b)[0], count(after)[1] - count(b)[1]];
  return {
    state: {
      ...state,
      blocks: state.blocks.map((x) => (x.id === b.id ? after : x)),
      goals: sessions || minutes
        ? state.goals.map((g) => (g.id === b.goal_id ? { ...g, sessions_done: Math.max(0, g.sessions_done + sessions), minutes_done: Math.max(0, g.minutes_done + minutes) } : g))
        : state.goals,
      streak: sessions > 0 && b.kind === 'session'
        ? { count: state.streak.count + 1, since: state.streak.since ?? after.starts_at }
        : state.streak,
    },
  };
}

/** A queue of changes in order; what clashes is left out and handed back. */
export function applyAll(state: AppState, actions: PendingAction[]): { state: AppState; clashes: PendingAction[] } {
  const clashes: PendingAction[] = [];
  let now = state;
  for (const a of actions) {
    const out = applyAction(now, a);
    if ('clash' in out) clashes.push(a);
    else now = out.state;
  }
  return { state: now, clashes };
}

/** What the server closes every hour (worker_mark_missed), so the phone shows it without internet too. */
export function settle(state: AppState, now: Date = new Date()): AppState {
  const time = now.getTime();
  let changed = false;
  const blocks = state.blocks.map((b): Block => {
    if (b.kind !== 'session') return b;
    const end = ms(b.ends_at);
    if ((b.status === 'planned' || b.status === 'snoozed') && end + 30 * MIN < time) {
      changed = true;
      return { ...b, status: 'missed' };
    }
    if (b.status === 'in_progress' && end + 360 * MIN < time) {
      changed = true;
      const from = Math.max(ms(b.started_at ?? b.starts_at), ms(b.starts_at));
      return { ...b, status: 'done', finished_at: b.ends_at, minutes_done: b.minutes_done ?? Math.max(0, Math.min(1440, Math.round((end - from) / MIN))) };
    }
    return b;
  });
  return changed ? { ...state, blocks } : state;
}
