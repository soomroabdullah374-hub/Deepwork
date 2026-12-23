import { describe, expect, it } from '@jest/globals';
import { outlook, sessionsLeft } from '../outlook';
import type { AppState, Goal } from '../types';
import { block, makeState, NOW } from './fixtures';

// Sunday 25 Oct 2026, 17:15. g_ai: Mon, Wed, Sat at 20:00 for 90 min until 15 Dec, 2 of 5 milestones since 5 Oct.
const state = makeState();
const ai = state.goals[0];
const see = (over: Partial<Goal> = {}, more: Partial<AppState> = {}) => outlook({ ...state, ...more }, { ...ai, ...over }, NOW);
const milestones = (done: number, of: number) => ai.milestones.slice(0, 1).flatMap((m) => Array.from({ length: of }, (_, i) => ({ ...m, id: `m${i}`, done_at: i < done ? '2026-10-20T00:00:00Z' : null })));

describe('sessions left until the deadline', () => {
  const booked = ['2026-10-26', '2026-10-28', '2026-10-31', '2026-11-02', '2026-11-04', '2026-11-07'].map((d, i) =>
    block(`n${i}`, 'session', ai.title, `${d}T20:00`, `${d}T21:30`, { goal_id: ai.id }));

  it('counts what is booked for the next two weeks and the rhythm after that', () => {
    expect(sessionsLeft({ ...state, blocks: booked }, ai, NOW)).toBe(22);
    // one removed, one added by hand
    const changed = [{ ...booked[0], status: 'cancelled' as const }, ...booked.slice(1), block('x', 'session', ai.title, '2026-10-27T10:00', '2026-10-27T11:00', { goal_id: ai.id })];
    expect(sessionsLeft({ ...state, blocks: changed }, ai, NOW)).toBe(22);
    expect(sessionsLeft({ ...state, blocks: booked.slice(2) }, ai, NOW)).toBe(20);
  });

  it('stops at the deadline and starts at the start date', () => {
    expect(sessionsLeft({ ...state, blocks: booked }, { ...ai, deadline: '2026-10-31' }, NOW)).toBe(3);
    expect(sessionsLeft({ ...state, blocks: [] }, { ...ai, start_date: '2026-12-01' }, NOW)).toBe(6); // 2, 5, 7, 9, 12 and 14 Dec
    expect(sessionsLeft({ ...state, blocks: [] }, { ...ai, rule: null }, NOW)).toBe(0);
  });
});

describe('where a goal is heading', () => {
  it('says when the last milestone is done at this pace', () => {
    // 2 of 5 in 20 days: 3 more take 30
    expect(see()).toMatchObject({ tone: 'good', title: 'On track' });
    expect(see().text).toBe('At this pace the last milestone is done around 24 Nov, 21 days before the deadline.');
    expect(see({ deadline: '2026-11-24' }).text).toContain('around 24 Nov, right on the deadline.');
    expect(see({ deadline: '2026-11-23' })).toMatchObject({ tone: 'warn', title: 'Behind', go: 'session' });
    expect(see({ deadline: '2026-11-23' }).text).toBe('At this pace the last milestone is done around 24 Nov, 1 day after the deadline. One more session a week, or a later deadline, would help.');
  });

  it('does not guess from the first days or before the first milestone', () => {
    expect(see({ created_at: '2026-10-21T00:00:00Z' }).title).toMatch(/^\d+ sessions left$/);
    const none = see({ milestones: milestones(0, 5) });
    expect(none).toMatchObject({ tone: 'plain' });
    expect(none.text).toMatch(/^About \d+ for each milestone\.$/);
  });

  it('warns when there are fewer sessions than milestones', () => {
    const o = see({ deadline: '2026-10-28', milestones: milestones(0, 5) }, { blocks: [block('n', 'session', ai.title, '2026-10-26T20:00', '2026-10-26T21:30', { goal_id: ai.id })] });
    expect(o).toMatchObject({ tone: 'warn', title: '1 session left', go: 'session' });
    expect(o.text).toBe('That is little for 5 milestones. Add sessions, or move the deadline.');
  });

  it('knows a goal without milestones, one that is over and one that has not begun', () => {
    expect(see({ milestones: [] }).text).toBe('Until 15 Dec. Milestones would show whether you are on track.');
    expect(see({ milestones: milestones(5, 5) })).toMatchObject({ tone: 'good', title: 'Every milestone is done', go: 'finish' });
    expect(see({ deadline: '2026-10-22' })).toMatchObject({ tone: 'warn', title: 'The deadline has passed', go: 'edit' });
    expect(see({ deadline: '2026-10-22' }).text).toBe('It was 3 days ago, and 3 of 5 milestones are left. Pick a new one, or finish the goal.');
    expect(see({ status: 'paused' })).toMatchObject({ title: 'Paused', go: 'resume' });
    expect(see({ status: 'done' }).text).toBe('2 sessions and 2 h 55 min of deep work went into it.');
    expect(see({ start_date: '2026-11-02' })).toMatchObject({ tone: 'plain', title: 'Starts Mon 2 Nov' });
  });
});
