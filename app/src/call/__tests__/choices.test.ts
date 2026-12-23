import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ApiError } from '../../lib/http';
import type { PhoneAlarm } from '../../lib/plan';
import type { AppState, Block } from '../../lib/types';
import { makeState } from '../../lib/__tests__/fixtures';
import { localToUtc } from '../../lib/time';

const mockAct = jest.fn<(id: string, action: string, body?: object) => Promise<Block>>();
const mockGoOffIn = jest.fn();
const mockFinish = jest.fn();
jest.mock('../../lib/sync', () => ({ act: mockAct }));
jest.mock('../../../modules/deepwork-call', () => ({ goOffIn: mockGoOffIn, finishReminder: mockFinish }));

const { choicesFor } = require('../choices') as typeof import('../choices');
const alarm = (over: Partial<PhoneAlarm>): PhoneAlarm => ({
  id: 'x', kind: 'call', mode: 'call', at: 0, until: 0, title: 'T', body: '', url: '', group: 'g', buttons: [], unless_answered: true, ...over,
});
const ids = (a: PhoneAlarm, s: AppState | null) => choicesFor(a, s).map((c) => c.id);
const pick = (a: PhoneAlarm, s: AppState | null, id: string) => choicesFor(a, s).find((c) => c.id === id)!;

describe('the buttons on a call', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  const session = alarm({ about: 'block', block_id: 's_sun25' });

  it('fit what the call is about', () => {
    const state = makeState();
    expect(ids(session, state)).toEqual(['start', 'snooze', 'skip']);
    expect(ids(alarm({ about: 'block', block_id: 'c_mon26' }), state)).toEqual(['ok', 'again', 'skip']);
    expect(ids(alarm({ about: 'note' }), state)).toEqual(['done', 'again']);
    expect(ids(alarm({ about: 'day' }), state)).toEqual(['ok', 'open']);
    expect(ids(alarm({ about: 'test' }), state)).toEqual(['ok']);
    // started, done or gone in the meantime
    expect(ids(alarm({ about: 'block', block_id: 'done1' }), state)).toEqual(['ok']);
    expect(ids(alarm({ about: 'block', block_id: 'gone' }), state)).toEqual(['ok']);
    expect(ids(session, null)).toEqual(['ok']);
  });

  it('start opens the timer', async () => {
    mockAct.mockResolvedValue(makeState().blocks[1]);
    const out = await pick(session, makeState(), 'start').run();
    expect(mockAct).toHaveBeenCalledWith('s_sun25', 'start');
    expect(out).toMatchObject({ url: 'deepwork://focus/s_sun25', say: { text: "Great, let's start." } });
  });

  it('10 minutes later says the new time', async () => {
    mockAct.mockResolvedValue({ ...makeState().blocks[1], starts_at: localToUtc('2026-10-25T18:10', 'Asia/Karachi').toISOString() });
    const out = await pick(session, makeState(), 'snooze').run();
    expect(mockAct).toHaveBeenCalledWith('s_sun25', 'snooze', { minutes: 10 });
    expect(out).toMatchObject({ say: { text: 'Okay, it is now at 6:10 PM.' } });
  });

  it('asks for another time when that one is taken', async () => {
    mockAct.mockRejectedValue(new ApiError(409, 'clash', 'That time is taken.', { with: { title: 'Gym' } }));
    const state = makeState();
    state.profile.language = 'ur-Latn';
    const out = await pick(session, state, 'snooze').run();
    expect(out).toEqual({ ask: { text: 'Us waqt Gym hai. Kis waqt rakhein?', tts: 'اس وقت Gym ہے۔ کس وقت رکھیں؟' } });
  });

  it('done with a reminder of your own: the phone hears it, so nothing more comes', async () => {
    const note = alarm({ about: 'note', reminder_id: 'r1' });
    expect(await pick(note, makeState(), 'done').run()).toMatchObject({ say: { text: 'Well done. Bye.' } });
    expect(mockFinish).toHaveBeenCalledWith(note);
  });

  it('again in 10 minutes rings even though this call was answered', async () => {
    const note = alarm({ about: 'note' });
    await pick(note, makeState(), 'again').run();
    expect(mockGoOffIn).toHaveBeenCalledWith(600, { ...note, unless_answered: false });
  });
});
