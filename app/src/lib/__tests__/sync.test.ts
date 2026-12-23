import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { PressedButton } from '../../../modules/deepwork-call';
import type { AppState, Block } from '../types';
import { makeState } from './fixtures';

// what the phone's files and the native side hold; survives a "restart" of the app
const mockFiles = new Map<string, string>();
let mockPressed: PressedButton[] = [];
let mockStatus = 'signed_in';

jest.mock('../saved', () => ({
  readSaved: (name: string) => (mockFiles.has(name) ? JSON.parse(mockFiles.get(name)!) : null),
  writeSaved: (name: string, value: unknown) => {
    mockFiles.set(name, JSON.stringify(value));
  },
  forgetSaved: (...names: string[]) => names.forEach((n) => mockFiles.delete(n)),
}));
jest.mock('../api', () => ({
  api: { state: jest.fn(), blockAction: jest.fn(), putAlarms: jest.fn(), putPhone: jest.fn(), registerDevice: jest.fn() },
}));
jest.mock('../auth', () => ({ onAccountReset: jest.fn(), bootstrap: jest.fn(async () => undefined), getAuth: () => ({ status: mockStatus, user: null }) }));
jest.mock('../prefs', () => ({ loadPrefs: jest.fn(async () => undefined) }));
jest.mock('../phone', () => ({ setPhone: jest.fn(async () => undefined), reportPhone: jest.fn(async () => undefined), forgetPhone: jest.fn() }));
jest.mock('../../../modules/deepwork-call', () => ({
  pressedButtons: () => [...mockPressed],
  forgetPressed: (ids: string[]) => {
    mockPressed = mockPressed.filter((p) => !ids.includes(p.id));
  },
  installedVersion: () => null, // as in a browser: there is nothing to update
}));

function load() {
  jest.resetModules();
  const sync: typeof import('../sync') = require('../sync');
  const cache: typeof import('../cache') = require('../cache');
  // no day-long timers: the test process would wait for them
  cache.queryClient.setDefaultOptions({ queries: { gcTime: Infinity, retry: false } });
  const { api }: typeof import('../api') = require('../api');
  const phone: typeof import('../phone') = require('../phone');
  const { ApiError }: typeof import('../http') = require('../http');
  const auth: typeof import('../auth') = require('../auth');
  const shown = () => cache.queryClient.getQueryData<AppState>(cache.STATE_KEY)!;
  const status = (id: string) => shown().blocks.find((b) => b.id === id)?.status;
  const offline = () => new ApiError(0, 'offline', 'no internet');
  return { sync, cache, api: jest.mocked(api), phone: jest.mocked(phone), auth: jest.mocked(auth), ApiError, shown, status, offline };
}

// far enough ahead to be planned whenever the test runs
const soon = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
function state(): AppState {
  const s = makeState();
  s.blocks = [
    { ...s.blocks[0], id: 's1', kind: 'session', status: 'planned', starts_at: soon(60), ends_at: soon(120) },
    { ...s.blocks[0], id: 's2', kind: 'session', status: 'planned', starts_at: soon(180), ends_at: soon(240) },
  ];
  return s;
}
const after = (b: Block | undefined, patch: Partial<Block>) => ({ ...b!, ...patch });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('keeping server, phone and screens in step', () => {
  beforeEach(() => {
    mockFiles.clear();
    mockPressed = [];
  });

  it('saves what the server says, shows it and sets the phone', async () => {
    const { sync, api, phone, shown } = load();
    const s = state();
    api.state.mockResolvedValue(s);
    await sync.refresh();
    expect(shown().blocks).toEqual(s.blocks);
    expect(phone.setPhone).toHaveBeenCalledWith(shown());
    expect(phone.reportPhone).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockFiles.get('state')!).state.blocks).toEqual(s.blocks);
  });

  it('opens with the saved plan when there is no internet', async () => {
    const first = load();
    first.api.state.mockResolvedValue(state());
    await first.sync.refresh();

    const second = load();
    second.api.state.mockRejectedValue(second.offline());
    second.sync.openSaved();
    expect(second.shown().blocks).toHaveLength(2);
    await expect(second.sync.refresh()).rejects.toMatchObject({ code: 'offline' });
    expect(second.shown().blocks).toHaveLength(2);
    // the alarms are set again from what is saved
    expect(second.phone.setPhone).toHaveBeenCalled();
  });

  it('shows a change at once, keeps it offline, and sends it when it can', async () => {
    const a = load();
    a.api.state.mockResolvedValue(state());
    await a.sync.refresh();
    a.api.blockAction.mockRejectedValue(a.offline());
    a.api.state.mockRejectedValue(a.offline());
    const block = await a.sync.act('s1', 'skip', { reason: 'Not well' });
    expect(block).toMatchObject({ status: 'skipped', note: 'Not well' });
    expect(a.status('s1')).toBe('skipped');
    expect(a.phone.setPhone).toHaveBeenLastCalledWith(a.shown());
    await settled();

    // the app was closed and opened again, still without internet
    const b = load();
    b.sync.openSaved();
    expect(b.status('s1')).toBe('skipped');

    // back online: it is sent first, then the server's state is taken
    const order: string[] = [];
    b.api.blockAction.mockImplementation(async () => {
      order.push('action');
      return after(b.shown().blocks[0], { status: 'skipped' });
    });
    b.api.state.mockImplementation(async () => {
      order.push('state');
      const s = state();
      s.blocks[0].status = 'skipped';
      return s;
    });
    await b.sync.refresh();
    expect(order).toEqual(['action', 'state']);
    expect(b.api.blockAction.mock.calls[0].slice(0, 2)).toEqual(['s1', 'skip']);
    expect(b.status('s1')).toBe('skipped');
  });

  it('says no at once when the time is taken, without asking the server', async () => {
    const { sync, api, status } = load();
    const s = state();
    api.state.mockResolvedValue(s);
    await sync.refresh();
    await expect(sync.act('s1', 'move', { starts_at: s.blocks[1].starts_at })).rejects.toMatchObject({ code: 'clash', data: { with: { id: 's2' } } });
    expect(api.blockAction).not.toHaveBeenCalled();
    expect(status('s1')).toBe('planned');
  });

  it('takes the buttons pressed on reminders while the app was closed, once', async () => {
    const { sync, api, status, phone } = load();
    api.state.mockResolvedValue(state());
    await sync.refresh();
    api.blockAction.mockImplementation(async () => after(undefined, {}) as never);
    mockPressed = [{ id: 'n1', type: 'skip', block_id: 's2', at: Date.now() }];
    phone.setPhone.mockClear();
    expect(sync.takePressed()).toBe(true);
    expect(status('s2')).toBe('skipped');
    expect(phone.setPhone).toHaveBeenCalledTimes(1);
    expect(mockPressed).toEqual([]);
    expect(sync.takePressed()).toBe(false);
  });

  it('is not fooled by an answer from before a change', async () => {
    const { sync, api, status } = load();
    api.state.mockResolvedValue(state());
    await sync.refresh();

    // a refresh is on its way when the session is skipped
    let answer: (s: AppState) => void = () => undefined;
    api.state.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const old = sync.refresh();
    await settled();
    const skipped = state();
    skipped.blocks[0].status = 'skipped';
    api.blockAction.mockResolvedValue(after(skipped.blocks[0], {}));
    api.state.mockResolvedValue(skipped);
    await sync.act('s1', 'skip');
    await settled();
    answer(state()); // it says "planned", from before
    await old.catch(() => undefined);
    await settled();
    expect(status('s1')).toBe('skipped');
    expect(JSON.parse(mockFiles.get('state')!).state.blocks[0].status).toBe('skipped');
  });

  it('puts things back when the server refuses, and says so', async () => {
    const { sync, api, status, ApiError } = load();
    const banner: typeof import('../banner') = require('../banner');
    const show = jest.spyOn(banner, 'showBanner').mockImplementation(() => undefined);
    api.state.mockResolvedValue(state());
    await sync.refresh();
    api.blockAction.mockRejectedValue(new ApiError(409, 'clash', 'That time is taken.'));
    await sync.act('s1', 'snooze', { minutes: 10 });
    expect(status('s1')).toBe('snoozed');
    await settled();
    await settled();
    expect(status('s1')).toBe('planned');
    expect(show).toHaveBeenCalledWith(expect.stringContaining('That time is taken.'), 'danger', 5000);
  });

  it('forgets everything with the account', async () => {
    const { sync, api, auth, cache, phone } = load();
    api.state.mockResolvedValue(state());
    await sync.refresh();
    const forget = auth.onAccountReset.mock.calls[0][0];
    await forget();
    expect(mockFiles.size).toBe(0);
    expect(cache.queryClient.getQueryData(cache.STATE_KEY)).toBeUndefined();
    expect(phone.forgetPhone).toHaveBeenCalledTimes(1);
  });

  describe('without a screen', () => {
    const background = () => (require('../background') as typeof import('../background')).syncInBackground;
    beforeEach(() => {
      mockStatus = 'signed_in';
    });

    it('sends what was pressed and waits until the phone is set', async () => {
      const first = load();
      first.api.state.mockResolvedValue(state());
      await first.sync.refresh();

      mockPressed = [{ id: 'p1', type: 'skip', block_id: 's1', at: Date.now() }];
      const { api, phone, status } = load();
      api.blockAction.mockImplementation(async () => after(state().blocks[0], { status: 'skipped' }));
      api.state.mockResolvedValue({ ...state(), blocks: state().blocks.map((b) => (b.id === 's1' ? { ...b, status: 'skipped' as const } : b)) });
      let told = false;
      phone.reportPhone.mockImplementation(async () => {
        await settled();
        told = true;
      });
      await background()();
      expect(api.blockAction).toHaveBeenCalledWith('s1', 'skip', expect.objectContaining({ key: 'p1' }));
      expect(status('s1')).toBe('skipped');
      expect(told).toBe(true);
      expect(mockPressed).toEqual([]);
    });

    it('still sets the phone from the saved plan without internet, once for two starts', async () => {
      const first = load();
      first.api.state.mockResolvedValue(state());
      await first.sync.refresh();

      const { api, phone, offline } = load();
      api.state.mockRejectedValue(offline());
      const run = background();
      await Promise.all([run(), run()]);
      expect(phone.setPhone).toHaveBeenCalled();
      expect(api.state).toHaveBeenCalledTimes(1);
    });

    it('asks the server nothing before there is an account', async () => {
      mockStatus = 'signed_out';
      const { api } = load();
      await background()();
      expect(api.state).not.toHaveBeenCalled();
    });
  });
});

describe('a running session', () => {
  beforeEach(() => {
    mockFiles.clear();
    mockPressed = [];
  });
  const running = (over: Partial<Block> = {}): AppState => {
    const s = state();
    s.blocks[0] = { ...s.blocks[0], status: 'in_progress', starts_at: soon(-30), started_at: soon(-30), ends_at: soon(30), ...over };
    return s;
  };
  const block = (s: AppState, id: string) => s.blocks.find((b) => b.id === id)!;
  const open = async (s: AppState) => {
    const all = load();
    all.api.state.mockResolvedValue(s);
    await all.sync.refresh();
    all.api.blockAction.mockRejectedValue(all.offline());
    all.api.state.mockRejectedValue(all.offline());
    return { ...all, session: require('../session') as typeof import('../session'), focus: require('../focus') as typeof import('../focus') };
  };

  it('ends when another one starts', async () => {
    const { sync, shown, status } = await open(running());
    await sync.act('s2', 'start');
    expect(status('s1')).toBe('done');
    expect(block(shown(), 's1').minutes_done).toBe(30);
    expect(status('s2')).toBe('in_progress');
  });

  it('does not count breaks, also when Done was pressed on the notification', async () => {
    const { sync, focus, shown } = await open(running());
    focus.takeBreak('s1', Date.now() - 10 * 60_000);
    mockPressed = [{ id: 'p1', type: 'finish', block_id: 's1', at: Date.now() }];
    expect(sync.takePressed()).toBe(true);
    expect(block(shown(), 's1')).toMatchObject({ status: 'done', minutes_done: 20 });
    expect(focus.onBreak()).toBeNull();
  });

  it('goes on for ten minutes from the moment the button was pressed', async () => {
    const { sync, shown } = await open(running({ ends_at: soon(-4) }));
    mockPressed = [
      { id: 'p1', type: 'extend', block_id: 's1', at: Date.now() - 60_000, minutes: 10 },
      { id: 'p2', type: 'extend', block_id: 's1', at: Date.now(), minutes: 10 },
    ];
    sync.takePressed();
    const left = (new Date(block(shown(), 's1').ends_at).getTime() - Date.now()) / 60_000;
    // twice ten minutes, the first from a minute ago; whole minutes, never too few
    expect(left).toBeGreaterThanOrEqual(18.9);
    expect(left).toBeLessThanOrEqual(20);
  });

  it('moves its end by the break, or as far as there is room', async () => {
    const free = await open(running());
    free.focus.takeBreak('s1', Date.now() - 5 * 60_000);
    expect(await free.session.resumeSession(block(free.shown(), 's1'))).toBeNull();
    // the timer goes on where it stood; the end itself only moves in whole minutes
    expect(Math.round(free.focus.leftMs(block(free.shown(), 's1')) / 60_000)).toBe(35);
    const end = (new Date(block(free.shown(), 's1').ends_at).getTime() - Date.now()) / 60_000;
    expect(end).toBeGreaterThan(34.9);
    expect(end).toBeLessThanOrEqual(36);

    const s = running();
    s.blocks[1] = { ...s.blocks[1], title: 'Dentist', starts_at: soon(33), ends_at: soon(60) };
    mockFiles.clear();
    const tight = await open(s);
    tight.focus.takeBreak('s1', Date.now() - 20 * 60_000);
    expect(await tight.session.resumeSession(block(tight.shown(), 's1'))).toMatchObject({ title: 'Dentist' });
    expect(Math.round((new Date(block(tight.shown(), 's1').ends_at).getTime() - Date.now()) / 60_000)).toBe(33);
    expect(tight.focus.leftMs(block(tight.shown(), 's1'))).toBeGreaterThan(32 * 60_000);
  });
});
