import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { block } from './fixtures';

const mockFiles = new Map<string, unknown>();
jest.mock('../saved', () => ({
  readSaved: (name: string) => mockFiles.get(name) ?? null,
  writeSaved: (name: string, value: unknown) => void mockFiles.set(name, JSON.parse(JSON.stringify(value))),
  forgetSaved: (...names: string[]) => names.forEach((n) => mockFiles.delete(n)),
}));

let focus: typeof import('../focus');
const load = () => jest.isolateModules(() => {
  focus = require('../focus');
});
beforeEach(() => {
  mockFiles.clear();
  load();
});

const MIN = 60_000;
const session = (over = {}) => block('b1', 'session', 'Cloud labs', '2026-10-25T18:00', '2026-10-25T19:00', { status: 'in_progress', ...over });
const start = new Date(session().starts_at).getTime();
const later = (b: ReturnType<typeof session>, minutes: number) => ({ ...b, ends_at: new Date(new Date(b.ends_at).getTime() + minutes * MIN).toISOString() });

describe('the clock of a running session', () => {
  it('counts down to the end and up from the start', () => {
    const b = session({ started_at: new Date(start).toISOString() });
    expect(focus.leftMs(b, start + 20 * MIN)).toBe(40 * MIN);
    expect(focus.focusedMinutes(b, start + 20 * MIN)).toBe(20);
    // the time after the end is not focus time by itself
    expect(focus.leftMs(b, start + 70 * MIN)).toBe(-10 * MIN);
    expect(focus.focusedMinutes(b, start + 70 * MIN)).toBe(60);
  });

  it('stands still on a break and goes on where it was', () => {
    let b = session({ started_at: new Date(start).toISOString() });
    focus.takeBreak('b1', start + 20 * MIN);
    expect(focus.onBreak()).toEqual({ block_id: 'b1', since: start + 20 * MIN });
    expect(focus.leftMs(b, start + 27 * MIN)).toBe(40 * MIN);
    expect(focus.focusedMinutes(b, start + 27 * MIN)).toBe(20);

    const move = focus.endBreak('b1', start + 27.5 * MIN);
    expect(move).toBe(8); // whole minutes, and never too few
    b = later(b, move);
    expect(focus.onBreak()).toBeNull();
    expect(focus.leftMs(b, start + 27.5 * MIN)).toBe(40 * MIN);
    expect(focus.focusedMinutes(b, start + 37.5 * MIN)).toBe(30);
    expect(focus.focusedMinutes(b, start + 200 * MIN)).toBe(60);
  });

  it('uses the seconds left over from one break for the next', () => {
    let b = session({ started_at: new Date(start).toISOString() });
    focus.takeBreak('b1', start + 10 * MIN);
    b = later(b, focus.endBreak('b1', start + 10.25 * MIN)); // 15 seconds: the end moves a minute
    focus.takeBreak('b1', start + 20 * MIN);
    const move = focus.endBreak('b1', start + 20.5 * MIN);
    expect(move).toBe(0);
    expect(focus.leftMs(b, start + 20.5 * MIN)).toBe(40.25 * MIN);
  });

  it('survives closing the app', () => {
    const b = session({ started_at: new Date(start).toISOString() });
    focus.takeBreak('b1', start + 20 * MIN);
    load();
    expect(focus.leftMs(b, start + 90 * MIN)).toBe(40 * MIN);
    // another session has no part in it
    expect(focus.leftMs({ ...b, id: 'b2' }, start + 30 * MIN)).toBe(30 * MIN);
    focus.forgetBreaks();
    load();
    expect(focus.onBreak()).toBeNull();
  });

  it('keeps the planned end when it could not move', () => {
    const b = session({ started_at: new Date(start).toISOString() });
    focus.takeBreak('b1', start + 20 * MIN);
    focus.endBreak('b1', start + 25.5 * MIN);
    focus.endMoved('b1');
    expect(focus.leftMs(b, start + 25.5 * MIN)).toBe(34.5 * MIN);
    expect(focus.focusedMinutes(b, start + 60 * MIN)).toBe(55); // 54.5 without the break
  });

  it('adds ten minutes from now once the time was up', () => {
    const b = session();
    expect(focus.extension(b, 10, start + 30 * MIN)).toBe(10);
    expect(focus.extension(b, 10, start + 64.2 * MIN)).toBe(15);
    expect(focus.extension(b, 10, start + 24 * 60 * MIN)).toBe(240);
  });
});
