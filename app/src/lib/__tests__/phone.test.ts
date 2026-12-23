import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { AppState } from '../types';
import type { PhonePlan } from '../plan';
import { block, makeState, NOW, reminder } from './fixtures';
import { localToUtc } from '../time';

const mockNative = {
  phoneAvailable: true,
  setPlan: jest.fn(async (_plan: unknown) => 1),
  clearPhone: jest.fn(),
  showFocus: jest.fn(),
  hideFocus: jest.fn(),
  pushToken: jest.fn(async (): Promise<string | null> => 'token-1'),
  phoneChecks: jest.fn((): object | null => ({ notifications: true, ring_volume: 0.5, media_volume: 0.4, started_at: 5, armed: 12 })),
  ringHistory: jest.fn((): object[] => []),
  installedVersion: () => ({ code: 7, version: '2.0.0' }),
};
jest.mock('../../../modules/deepwork-call', () => mockNative);
const mockApi = {
  putAlarms: jest.fn(async (_a: unknown) => ({ alarms: 1 })),
  registerDevice: jest.fn(async (_t: string) => ({ registered: true })),
  putPhone: jest.fn(async (_r: unknown) => ({ saved: true })),
};
jest.mock('../api', () => ({ api: mockApi }));
const mockFiles = new Map<string, unknown>();
jest.mock('../saved', () => ({
  readSaved: (name: string) => mockFiles.get(name) ?? null,
  writeSaved: (name: string, value: unknown) => void mockFiles.set(name, JSON.parse(JSON.stringify(value))),
  forgetSaved: (...names: string[]) => names.forEach((n) => mockFiles.delete(n)),
}));
jest.mock('expo-localization', () => ({ getCalendars: () => [{ uses24hourClock: false }] }));
jest.mock('expo-device', () => ({ manufacturer: 'vivo', modelName: 'V2023', osVersion: '11' }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '2.0.0' } } }));

let phone: typeof import('../phone');
beforeEach(() => {
  jest.clearAllMocks();
  mockFiles.clear();
  jest.isolateModules(() => {
    phone = require('../phone');
  });
});

const running = (state: AppState, over = {}): AppState => ({
  ...state,
  blocks: state.blocks.map((b) => (b.id === 's_sun25' ? { ...b, status: 'in_progress' as const, started_at: b.starts_at, ...over } : b)),
});
const at = (local: string) => localToUtc(local, 'Asia/Karachi');

describe('handing the plan to the phone', () => {
  it('sets it once, and again only when something changed', async () => {
    const state = makeState();
    await phone.setPhone(state, NOW);
    await phone.setPhone({ ...state }, new Date(NOW.getTime() + 60_000));
    expect(mockNative.setPlan).toHaveBeenCalledTimes(1);
    state.blocks.push(block('new', 'commitment', 'Dentist', '2026-10-27T10:00', '2026-10-27T11:00'));
    await phone.setPhone({ ...state }, new Date(NOW.getTime() + 120_000));
    expect(mockNative.setPlan).toHaveBeenCalledTimes(2);
  });

  it('tells the phone when something is gone, also when all its times are past', async () => {
    // "In 10 min" was pressed on its note, or its call was missed: more of it is still to come
    const state = makeState({ reminders: [reminder('r1', 'Take medicine', '17:20', { on_date: '2026-10-25', weekdays: [] })] });
    await phone.setPhone(state, at('2026-10-25T17:25'));
    await phone.setPhone({ ...state, reminders: [] }, at('2026-10-25T17:26'));
    const plans = mockNative.setPlan.mock.calls.map(([plan]) => (plan as PhonePlan).groups.some((g) => g.startsWith('custom:r1')));
    expect(plans).toEqual([true, false]);
  });

  it('tries again when the phone refused', async () => {
    mockNative.setPlan.mockRejectedValueOnce(new Error('no'));
    const quiet = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await phone.setPhone(makeState(), NOW);
    await phone.setPhone(makeState(), NOW);
    expect(mockNative.setPlan).toHaveBeenCalledTimes(2);
    quiet.mockRestore();
  });
});

describe('the countdown while a session runs', () => {
  it('appears with the start, follows the end and goes when it is over', async () => {
    const state = makeState();
    await phone.setPhone(running(state), at('2026-10-25T18:05'));
    expect(mockNative.showFocus).toHaveBeenCalledWith({
      block_id: 's_sun25', title: 'Cloud Data Engineering labs', body: 'Until 7:00 PM', ends_at: at('2026-10-25T19:00').getTime(),
    });
    await phone.setPhone(running(state), at('2026-10-25T18:06'));
    expect(mockNative.showFocus).toHaveBeenCalledTimes(1);
    await phone.setPhone(running(state, { ends_at: at('2026-10-25T19:10').toISOString() }), at('2026-10-25T18:07'));
    expect(mockNative.showFocus).toHaveBeenCalledTimes(2);
    await phone.setPhone(state, at('2026-10-25T18:08'));
    expect(mockNative.hideFocus).toHaveBeenCalledTimes(1);
    await phone.setPhone(state, at('2026-10-25T18:09'));
    expect(mockNative.hideFocus).toHaveBeenCalledTimes(1);
  });

  it('takes away one left from before the app was closed, and shows none after its end', async () => {
    await phone.setPhone(running(makeState()), at('2026-10-25T19:01'));
    expect(mockNative.showFocus).not.toHaveBeenCalled();
    expect(mockNative.hideFocus).toHaveBeenCalledTimes(1);
  });

  it('keeps the title to itself, and stays away when notifications are off', async () => {
    const hidden = running(makeState());
    hidden.profile.hide_titles = true;
    await phone.setPhone(hidden, at('2026-10-25T18:05'));
    expect(mockNative.showFocus).toHaveBeenCalledWith(expect.objectContaining({ title: 'Focus session' }));
    const off = running(makeState());
    off.profile.notifications_enabled = false;
    await phone.setPhone(off, at('2026-10-25T18:05'));
    expect(mockNative.hideFocus).toHaveBeenCalledTimes(1);
  });
});

describe('what the server is told', () => {
  it('the alarms, the address and the state of the phone, each only when it changed', async () => {
    await phone.setPhone(makeState(), NOW);
    await phone.reportPhone(NOW.getTime());
    expect(mockApi.putAlarms).toHaveBeenCalledTimes(1);
    expect(mockApi.registerDevice).toHaveBeenCalledWith('token-1');
    expect(mockApi.putPhone).toHaveBeenCalledWith(expect.objectContaining({ app_version: '2.0.0', model: 'vivo V2023', os_version: '11' }));
    // silent syncs are the phone's own business
    const sent = (mockApi.putAlarms.mock.calls[0][0] as { id: string }[]).map((a) => a.id);
    expect(sent.some((id) => id.startsWith('sync'))).toBe(false);
    expect(sent.some((id) => id.startsWith('call:s_sun25'))).toBe(true);

    // a volume that moved is no news, an alarm that went off neither
    mockNative.phoneChecks.mockReturnValue({ notifications: true, ring_volume: 0.9, media_volume: 0.1, started_at: 5, armed: 11 });
    await phone.reportPhone(NOW.getTime() + 20 * 60_000);
    expect(mockApi.putAlarms).toHaveBeenCalledTimes(1);
    expect(mockApi.registerDevice).toHaveBeenCalledTimes(1);
    expect(mockApi.putPhone).toHaveBeenCalledTimes(1);

    // a switch that was turned off is
    mockNative.phoneChecks.mockReturnValue({ notifications: false, ring_volume: 0.9, media_volume: 0.1, started_at: 5, armed: 11 });
    await phone.reportPhone(NOW.getTime() + 21 * 60_000);
    expect(mockApi.putPhone).toHaveBeenCalledTimes(2);
  });

  it('what failed to arrive is sent again next time', async () => {
    mockApi.putAlarms.mockRejectedValueOnce(new Error('offline'));
    await phone.setPhone(makeState(), NOW);
    await phone.reportPhone(NOW.getTime());
    await phone.reportPhone(NOW.getTime() + 1000);
    expect(mockApi.putAlarms).toHaveBeenCalledTimes(2);
    expect(mockApi.registerDevice).toHaveBeenCalledTimes(1);
  });
});
