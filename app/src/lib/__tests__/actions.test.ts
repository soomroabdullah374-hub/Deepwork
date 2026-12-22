import { describe, expect, it } from '@jest/globals';
import { applyAction, applyAll, type PendingAction, settle } from '../actions';
import { localTime, localToUtc } from '../time';
import type { AppState, Block } from '../types';
import { block, makeState, NOW, TZ } from './fixtures';

const at = (local: string) => localToUtc(local, TZ).getTime();
const act = (block_id: string, action: PendingAction['action'], body: PendingAction['body'] = {}, when = NOW.getTime()): PendingAction => ({
  id: `${block_id}-${action}-${when}`, block_id, action, body, at: when,
});
const get = (state: AppState, id: string) => state.blocks.find((b) => b.id === id)!;
const span = (b: Block) => `${localTime(b.starts_at, TZ)}–${localTime(b.ends_at, TZ)}`;
const run = (state: AppState, a: PendingAction) => {
  const out = applyAction(state, a);
  if ('clash' in out) throw new Error(`clash with ${out.clash.title}`);
  return out.state;
};

describe('changes made on the phone, before the server knows', () => {
  it('starts a session when it is started, early or late', () => {
    const early = get(run(makeState(), act('s_sun25', 'start')), 's_sun25');
    expect(early).toMatchObject({ status: 'in_progress', started_at: NOW.toISOString(), planned_min: 60 });
    expect(span(early)).toBe('17:15–18:15');
    // on time: it stays where it was
    const onTime = get(run(makeState(), act('s_sun25', 'start', {}, at('2026-10-25T18:00') + 20_000)), 's_sun25');
    expect(span(onTime)).toBe('18:00–19:00');
  });

  it('keeps the planned end when something follows', () => {
    const state = makeState();
    state.blocks.push(block('next', 'commitment', 'Dinner', '2026-10-25T19:00', '2026-10-25T20:00'));
    const late = get(run(state, act('s_sun25', 'start', {}, at('2026-10-25T18:20'))), 's_sun25');
    expect(span(late)).toBe('18:20–19:00');
    expect(late.planned_min).toBe(60);
  });

  it('finishes with the minutes done, a rating and a note, and counts it for the goal', () => {
    const started = run(makeState(), act('s_sun25', 'start', {}, at('2026-10-25T18:00')));
    const done = run(started, act('s_sun25', 'finish', { rating: 4, note: ' Went well ' }, at('2026-10-25T18:40')));
    expect(get(done, 's_sun25')).toMatchObject({ status: 'done', minutes_done: 40, planned_min: 60, rating: 4, note: 'Went well' });
    // the rest of its time is free again
    expect(span(get(done, 's_sun25'))).toBe('18:00–18:40');
    const goal = done.goals.find((g) => g.id === 'g_cloud')!;
    expect([goal.sessions_done, goal.minutes_done]).toEqual([3, 215]);
    expect(done.streak.count).toBe(2);
    // told by hand
    expect(get(run(started, act('s_sun25', 'finish', { minutes: 55 }, at('2026-10-25T19:30'))), 's_sun25').minutes_done).toBe(55);
    // "Done" without having started the timer: the whole session
    expect(get(run(makeState(), act('s_sat24', 'finish')), 's_sat24').minutes_done).toBe(90);
  });

  it('skips and cancels', () => {
    expect(get(run(makeState(), act('s_sun25', 'skip', { reason: 'Not well' })), 's_sun25')).toMatchObject({ status: 'skipped', note: 'Not well' });
    expect(get(run(makeState(), act('c_mon26', 'cancel')), 'c_mon26').status).toBe('cancelled');
  });

  it('snoozes from its start, or from now once it is due', () => {
    expect(span(get(run(makeState(), act('s_sun25', 'snooze')), 's_sun25'))).toBe('18:10–19:10');
    const due = get(run(makeState(), act('s_sun25', 'snooze', { minutes: 15 }, at('2026-10-25T18:20'))), 's_sun25');
    expect(span(due)).toBe('18:35–19:35');
    expect(due).toMatchObject({ status: 'snoozed', started_at: null });
    const state = makeState();
    state.blocks.push(block('next', 'commitment', 'Dinner', '2026-10-25T19:00', '2026-10-25T20:00'));
    expect(span(get(run(state, act('s_sun25', 'snooze')), 's_sun25'))).toBe('18:10–19:00');
    // less than ten minutes would be left
    expect(applyAction(state, act('s_sun25', 'snooze', { minutes: 55 }))).toMatchObject({ clash: { id: 'next' } });
  });

  it('moves and extends into free time only', () => {
    const moved = get(run(makeState(), act('s_sat24', 'move', { starts_at: localToUtc('2026-10-26T18:00', TZ).toISOString() })), 's_sat24');
    expect(moved.status).toBe('planned');
    expect(span(moved)).toBe('18:00–19:30');
    expect(applyAction(makeState(), act('s_sat24', 'move', { starts_at: localToUtc('2026-10-26T15:00', TZ).toISOString() }))).toMatchObject({ clash: { id: 'c_mon26' } });
    expect(span(get(run(makeState(), act('s_sun25', 'extend', { minutes: 30 })), 's_sun25'))).toBe('18:00–19:30');
  });

  it('puts one back, keeps a note and its own reminder times', () => {
    const skipped = run(makeState(), act('s_sun25', 'skip'));
    expect(get(run(skipped, act('s_sun25', 'restore', { status: 'planned' })), 's_sun25').status).toBe('planned');
    expect(get(run(makeState(), act('c_mon26', 'alerts', { lead_min: 45, call_lead_min: 0 })), 'c_mon26')).toMatchObject({ lead_min: 45, call_lead_min: 0 });
    expect(get(run(makeState(), act('c_mon26', 'alerts', { call_lead_min: 5 })), 'c_mon26')).toMatchObject({ lead_min: null, call_lead_min: 5 });
    expect(get(run(makeState(), act('c_mon26', 'note', { note: 'Bring laptop' })), 'c_mon26').note).toBe('Bring laptop');
  });

  it('applies a queue in order, and leaves out what cannot be', () => {
    const state = makeState();
    const { state: after, clashes } = applyAll(state, [
      act('s_sun25', 'start', {}, at('2026-10-25T18:00')),
      act('gone', 'skip'),
      act('s_sat24', 'move', { starts_at: localToUtc('2026-10-26T15:00', TZ).toISOString() }),
      act('s_sun25', 'finish', {}, at('2026-10-25T19:00')),
    ]);
    expect(get(after, 's_sun25')).toMatchObject({ status: 'done', minutes_done: 60 });
    expect(get(after, 's_sat24').status).toBe('missed');
    expect(clashes.map((c) => c.block_id)).toEqual(['s_sat24']);
    // what came in is untouched
    expect(get(state, 's_sun25').status).toBe('planned');
  });

  it('closes what is long over, as the server does every hour', () => {
    const state = makeState();
    const later = (local: string) => new Date(at(local));
    // half an hour after its end a session that was never started counts as missed
    expect(get(settle(state, later('2026-10-25T19:20')), 's_sun25').status).toBe('planned');
    expect(get(settle(state, later('2026-10-25T19:31')), 's_sun25').status).toBe('missed');
    // one left running is closed after six hours, with its whole length
    const running = run(state, act('s_sun25', 'start', {}, at('2026-10-25T18:00')));
    expect(get(settle(running, later('2026-10-26T00:30')), 's_sun25').status).toBe('in_progress');
    expect(get(settle(running, later('2026-10-26T01:01')), 's_sun25')).toMatchObject({ status: 'done', minutes_done: 60 });
    // a class is a class
    expect(get(settle(state, later('2026-10-27T12:00')), 'c_mon26').status).toBe('planned');
    // nothing to do: the same object, so nothing is drawn again
    expect(settle(state, NOW)).toBe(state);
  });
});
