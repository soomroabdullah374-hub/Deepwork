import { describe, expect, it } from '@jest/globals';
import { cardsOf, heading, ringsFor, savedLink, savedTitle, startNow } from '../outcome';
import type { Ring } from '../rings';
import { localDate } from '../time';
import type { ActionType, AssistantAction, AssistantPlan } from '../types';
import { block, makeState, NOW, TZ } from './fixtures';

const action = (type: ActionType, a: Partial<AssistantAction> = {}): AssistantAction => ({ index: 0, type, status: 'ok', summary: 'x', ...a });
const plan = (...actions: AssistantAction[]): AssistantPlan => ({
  run_id: 'r', transcript: 'x', reply_language: 'en', reply_text: 'x', reply_tts: 'x', ready: 0, actions: actions.map((a, index) => ({ ...a, index })),
});
const dateOf = (at: string) => localDate(at, TZ);

describe('the heading over the cards', () => {
  it.each([
    ['I found 1 change', plan(action('add_commitment'))],
    ['I found 2 changes', plan(action('add_reminder'), action('move_session', { status: 'clash' }))],
    // the day they also asked for is no change, and neither is what cannot be done
    ['I found 1 change', plan(action('add_goal', { status: 'needs_answer' }), action('show_schedule', { status: 'info' }), action('add_reminder', { status: 'invalid' }))],
    ['One question first', plan(action('clarify', { status: 'needs_answer' }))],
    ['Calling you now', plan(action('call_now', { status: 'info' }))],
    ['Starting now', plan(action('start_now', { status: 'info' }))],
    ['Here is your plan', plan(action('show_schedule', { status: 'info' }))],
    ['Nothing to change', plan(action('daily_call', { status: 'invalid' }))],
    ['Here’s what I found', plan(action('none', { status: 'info' }))],
  ])('%s', (text, p) => {
    expect(heading(p)).toBe(text);
  });
  it('shows no card for a plain answer', () => {
    expect(cardsOf(plan(action('none', { status: 'info' }), action('add_goal'))).map((a) => a.type)).toEqual(['add_goal']);
  });
});

describe('after saving', () => {
  it.each([
    ['Done. Your week still has no overlaps.', [action('add_commitment'), action('move_session')]],
    ['Done. Your goal is set, and the sessions are booked.', [action('add_goal')]],
    // "call me at 5"; "remind me", which notifies first; and only a notification
    ['Done. I’ll call you.', [action('add_reminder', { mode: 'call', about: 'note', lead_min: 0, call_lead_min: 0 })]],
    ['Done. I’ll call you.', [action('add_reminder', { mode: 'call', about: 'schedule' })]],
    ['Done. I’ll notify you, then call you.', [action('add_reminder', { mode: 'call', about: 'note' })]],
    ['Done. I’ll notify you, then call you.', [action('add_reminder', { mode: 'call', about: 'note', lead_min: 60, call_lead_min: 5 })]],
    ['Done. I’ll notify you.', [action('add_reminder', { mode: 'notify', about: 'note' })]],
    ['Done. I’ll remind you.', [action('add_reminder', { mode: 'call', about: 'note' }), action('add_reminder', { mode: 'notify', about: 'note' })]],
    ['Done. That won’t ring again.', [action('delete_reminder')]],
    ['Done. I’ll call you every day.', [action('daily_call', { local_start_time: '08:00' })]],
    ['Done. No more daily call.', [action('daily_call')]],
    ['Done. Your phone follows the new times.', [action('set_alerts')]],
    ['Done. Everything is saved.', [action('add_commitment'), action('add_reminder')]],
  ])('%s', (text, applied) => {
    expect(savedTitle(applied)).toBe(text);
  });

  it('leads to what was saved', () => {
    const link = (applied: AssistantAction[], id: string | null = 'id1') => savedLink(applied, applied.map((a) => ({ index: a.index, type: a.type, id })), dateOf).href;
    expect(link([action('add_goal')])).toBe('/goal/id1');
    expect(link([action('add_reminder'), action('daily_call', { index: 1 })])).toBe('/reminders');
    expect(link([action('move_session', { starts_at: '2026-10-28T15:00:00Z' })])).toEqual({ pathname: '/schedule', params: { date: '2026-10-28' } });
    expect(link([action('add_commitment', { local_date: '2026-10-27' })])).toEqual({ pathname: '/schedule', params: { date: '2026-10-27' } });
    expect(link([action('delete_commitment')])).toBe('/schedule');
  });

  const ring = (id: string, block_id?: string): Ring => ({ id, at: 0, call: id.startsWith('call'), label: '', block_id });
  const own = (id: string, reminder_id: string, starts_at: number): Ring => ({ ...ring(id), reminder_id, starts_at });
  const rings = [ring('lead:s_sun25', 's_sun25'), ring('start:s_sun25', 's_sun25'), own('lead:r1', 'r1', 5), own('lead:r2', 'r2', 5), own('call:r1', 'r1', 5), own('start:r1', 'r1', 5), ring('daily:9'), ring('lead:c_mon26', 'c_mon26'), ring('call:c_mon26', 'c_mon26'), ring('start:c_mon26', 'c_mon26'), ring('missed:c_mon26', 'c_mon26'), own('lead:r1:next', 'r1', 6)];
  const found = (applied: AssistantAction[], id: string | null) => ringsFor(rings, makeState().blocks, applied, [{ index: 0, type: applied[0].type, id }]).map((r) => r.id);
  it('says when the phone rings for it', () => {
    expect(found([action('add_commitment')], 'c1')).toEqual(['lead:c_mon26', 'call:c_mon26', 'start:c_mon26']);
    expect(found([action('add_session')], 's_sun25')).toEqual(['lead:s_sun25', 'start:s_sun25']);
    expect(found([action('add_goal')], 'g_cloud')).toEqual(['lead:s_sun25', 'start:s_sun25']);
    expect(found([action('add_reminder')], 'r1')).toEqual(['lead:r1', 'call:r1', 'start:r1']);
    expect(found([action('daily_call', { local_start_time: '08:00' })], null)).toEqual(['daily:9']);
    expect(found([action('set_alerts')], null)).toEqual(['lead:s_sun25', 'start:s_sun25']);
  });
  it('and nothing when nothing rings for it', () => {
    expect(found([action('daily_call')], null)).toEqual([]);
    expect(found([action('delete_reminder')], 'gone')).toEqual([]);
    expect(found([action('cancel_session')], 'gone')).toEqual([]);
  });
});

describe('start now', () => {
  const start = (a: Partial<AssistantAction> = {}, now = NOW, state = makeState()) => startNow(state, action('start_now', { status: 'info', ...a }), now);
  const later = new Date('2026-10-25T14:30:00Z'); // 19:30, free until tomorrow 14:00
  it('opens the session that was meant', () => {
    expect(start({ session_id: 's_mon26' })).toEqual({ open: 's_mon26' });
  });
  it('starts a new one with the usual length', () => {
    expect(start({}, later)).toEqual({ minutes: 60 });
    expect(start({ goal_id: 'g_ai' }, later)).toEqual({ minutes: 90, goal_id: 'g_ai' });
    expect(start({ title: 'Tax papers', duration_min: 25 }, later)).toEqual({ minutes: 25, title: 'Tax papers' });
  });
  it('fits in before the next thing when no length was said', () => {
    expect(start()).toEqual({ minutes: 45 });
  });
  it('asks when the length does not fit, or something else is on', () => {
    expect(start({ duration_min: 90 })).toEqual({ ask: true });
    expect(start({}, new Date('2026-10-25T12:57:00Z'))).toEqual({ ask: true }); // 3 minutes left
    expect(start({}, new Date('2026-10-26T10:00:00Z'))).toEqual({ ask: true }); // in the training class
    expect(start({ goal_id: 'g_ai' }, new Date('2026-10-25T13:05:00Z'))).toEqual({ ask: true }); // the other goal's time
  });
  it('takes the session that is planned right now', () => {
    expect(start({}, new Date('2026-10-25T13:05:00Z'))).toEqual({ open: 's_sun25' });
    const running = makeState({ blocks: [block('run', 'session', 'Now', '2026-10-25T17:00', '2026-10-25T18:00', { status: 'in_progress' })] });
    expect(start({}, NOW, running)).toEqual({ open: 'run' });
  });
});
