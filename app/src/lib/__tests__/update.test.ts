/// <reference types="node" />
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import appJson from '../../../app.json';
import type { NewVersion } from '../../../modules/deepwork-call';
import { planPhone } from '../plan';
import { makeState } from './fixtures';

const FEED = 'https://github.com/soomroabdullah374-hub/Deepwork/releases/latest/download/latest.json';
const NEXT: NewVersion = {
  code: 9, version: '2.1.0', url: 'https://github.com/soomroabdullah374-hub/Deepwork/releases/download/v2.1.0-build20/DeepWork.apk',
  size: 50_000_000, sha256: 'ab'.repeat(32), min_sdk: 24, news: ['Calls are louder', 'A new week view'],
};
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 23, 9, 0); // 14:00 in Karachi

const mockPhone = {
  mine: { code: 8, version: '2.0.0' } as { code: number; version: string } | null,
  alone: false,
  answer: 'ok' as 'ok' | 'offline' | 'space' | 'damaged',
  opens: true,
  asked: 0,
  listener: null as ((what: string) => void) | null,
  fetched: 0,
};
jest.mock('../../../modules/deepwork-call', () => ({
  installedVersion: () => mockPhone.mine,
  updateWhenIdle: () => mockPhone.alone,
  updateFetched: () => mockPhone.fetched,
  askUpdate: () => {
    mockPhone.asked++;
    return mockPhone.opens;
  },
  onPhoneChange: (l: (what: string) => void) => {
    mockPhone.listener = l;
    return () => (mockPhone.listener = null);
  },
  fetchUpdate: async (v: { size: number }) => {
    mockPhone.fetched = v.size / 2;
    mockPhone.listener?.('update');
    return mockPhone.answer;
  },
}));
// the address the app is really built with
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: jest.requireActual<{ expo: object }>('../../../app.json').expo } }));
const mockSaved: Record<string, unknown> = {};
jest.mock('../saved', () => ({
  readSaved: (name: string) => mockSaved[name] ?? null,
  writeSaved: (name: string, value: unknown) => {
    mockSaved[name] = JSON.parse(JSON.stringify(value));
  },
}));

/** The app starts anew: only what was saved is known. */
const opened = () => {
  jest.resetModules();
  return require('../update') as typeof import('../update');
};
/** Every address that was asked, and what GitHub answers. */
let asked: string[] = [];
let github: () => Promise<unknown>;
const says = (feed: unknown, ok = true) => (github = async () => ({ ok, json: async () => feed }));
const noInternet = () => (github = async () => Promise.reject(new Error('no internet')));

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  Object.assign(mockPhone, { mine: { code: 8, version: '2.0.0' }, alone: false, answer: 'ok', opens: true, asked: 0, fetched: 0 });
  delete mockSaved.update;
  asked = [];
  globalThis.fetch = ((url: string) => {
    asked.push(url);
    return github();
  }) as unknown as typeof fetch;
});

describe('what a release says about itself', () => {
  const { readFeed } = opened();
  it('is taken when it makes sense', () => {
    expect(readFeed(NEXT, FEED)).toEqual(NEXT);
    // an older or shorter one
    expect(readFeed({ ...NEXT, news: undefined, min_sdk: undefined }, FEED)).toEqual({ ...NEXT, news: [], min_sdk: 0 });
  });

  it('is not taken from elsewhere, or without everything that is needed', () => {
    const bad: unknown[] = [
      null, 'no', [], {},
      { ...NEXT, url: 'https://example.com/DeepWork.apk' },
      { ...NEXT, url: 'https://github.com/someone/else/releases/download/x/DeepWork.apk' },
      { ...NEXT, code: '9' }, { ...NEXT, code: 9.5 }, { ...NEXT, size: 0 }, { ...NEXT, sha256: 'ab' }, { ...NEXT, sha256: 'AB'.repeat(32) }, { ...NEXT, version: 2 },
    ];
    for (const feed of bad) expect(readFeed(feed, FEED)).toBeNull();
  });
});

describe('what scripts/release.mjs publishes', () => {
  const script = join(__dirname, '../../../../scripts/release.mjs');
  const release = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

  it('is a feed this app takes, and never the same version twice', () => {
    const folder = mkdtempSync(join(tmpdir(), 'release-'));
    const apk = join(folder, 'DeepWork.apk');
    writeFileSync(apk, 'the app');
    const url = `https://github.com/soomroabdullah374-hub/Deepwork/releases/download/v${appJson.expo.version}-build1/DeepWork.apk`;
    expect(release('make', apk, url, folder, '--last', 'none')).toMatchObject({ status: 0, stderr: '' });

    const feed = JSON.parse(readFileSync(join(folder, 'latest.json'), 'utf8'));
    expect(opened().readFeed(feed, appJson.expo.extra.updatesUrl)).toEqual(feed);
    expect(feed).toMatchObject({
      code: appJson.expo.android.versionCode, version: appJson.expo.version, url, size: 7,
      sha256: createHash('sha256').update('the app').digest('hex'), min_sdk: 24,
    });
    expect(feed.news.length).toBeGreaterThan(0);
    expect(readFileSync(join(folder, 'notes.md'), 'utf8')).toContain(`(${url})`);

    const again = release('check', '--last', join(folder, 'latest.json'));
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('Raise android.versionCode');
  });
});

describe('looking for a new version', () => {
  it('finds a newer one, keeps it, and asks GitHub only every six hours', async () => {
    says(NEXT);
    const app = opened();
    expect(app.updateState().next).toBeNull();
    expect(await app.lookForUpdate()).toBe('new');
    expect(app.updateState()).toMatchObject({ next: NEXT, byItself: false, step: 'none' });
    expect(asked).toEqual([FEED]);

    // after a restart it is there at once
    const again = opened();
    expect(again.updateState().next).toEqual(NEXT);
    expect(await again.lookForUpdate()).toBe('new');
    expect(asked).toHaveLength(1);
    jest.setSystemTime(T0 + 7 * HOUR);
    await again.lookForUpdate();
    expect(asked).toHaveLength(2);
    // asked for by hand it looks at once
    await again.lookForUpdate(true);
    expect(asked).toHaveLength(3);
  });

  it('has nothing to say when this one is the newest, or the new one is not for this phone', async () => {
    says({ ...NEXT, code: 8 });
    const app = opened();
    expect(await app.lookForUpdate()).toBe('newest');
    expect(app.updateState().next).toBeNull();
    expect(app.updateNote()).toBeNull();
  });

  it('forgets it once it is on the phone', async () => {
    says(NEXT);
    await opened().lookForUpdate();
    mockPhone.mine = { code: 9, version: '2.1.0' };
    const app = opened();
    expect(app.updateState().next).toBeNull();
    expect(app.updateNote()).toBeNull();
    expect(await app.lookForUpdate()).toBe('newest');
  });

  it('without internet keeps what it knows and tries again the next time', async () => {
    noInternet();
    const app = opened();
    expect(await app.lookForUpdate()).toBe('offline');
    says({}, false);
    expect(await app.lookForUpdate()).toBe('offline');
    says(NEXT);
    expect(await app.lookForUpdate()).toBe('new');
    noInternet();
    expect(await app.lookForUpdate(true)).toBe('offline');
    expect(app.updateState().next).toEqual(NEXT);
  });

  it('knows when Android brings it by itself, also after that was allowed later', async () => {
    says(NEXT);
    const app = opened();
    await app.lookForUpdate();
    expect(app.updateNote()).toEqual({ code: 9, version: '2.1.0', from: T0 });
    mockPhone.alone = true;
    await app.lookForUpdate();
    expect(app.updateState().byItself).toBe(true);
    expect(app.updateNote()?.from).toBe(T0 + 48 * HOUR);
  });

  it('does nothing where the app cannot update itself', async () => {
    mockPhone.mine = null;
    const app = opened();
    expect(await app.lookForUpdate(true)).toBe('newest');
    expect(asked).toEqual([]);
  });
});

describe('updating', () => {
  const ready = async () => {
    says(NEXT);
    const app = opened();
    await app.lookForUpdate();
    return app;
  };

  it('fetches the file, shows how far it is, and has Android ask', async () => {
    const app = await ready();
    const done = app.startUpdate();
    expect(app.updateState()).toMatchObject({ step: 'fetching', part: 0.5 });
    // a second tap changes nothing
    await app.startUpdate();
    await done;
    expect(app.updateState()).toMatchObject({ step: 'ready', part: 1, problem: null });
    expect(mockPhone.asked).toBe(1);
    // "Not now" on Android's page: asked once more
    await app.startUpdate();
    expect(mockPhone.asked).toBe(2);
  });

  it('says what went wrong and can be tried again', async () => {
    const app = await ready();
    for (const answer of ['offline', 'space', 'damaged'] as const) {
      mockPhone.answer = answer;
      await app.startUpdate();
      expect(app.updateState()).toMatchObject({ step: 'none', problem: answer });
    }
    expect(mockPhone.asked).toBe(0);
    mockPhone.answer = 'ok';
    mockPhone.opens = false;
    await app.startUpdate();
    expect(app.updateState()).toMatchObject({ step: 'ready', problem: 'page' });
    mockPhone.opens = true;
    await app.startUpdate();
    expect(app.updateState()).toMatchObject({ step: 'ready', problem: null });
  });
});

describe('the note about it', () => {
  const options = { h24: false, ringOnSilent: false, callTwice: true };
  const note = (from: number, now = from, profile = {}) => {
    const state = makeState();
    const plan = planPhone({ ...state, profile: { ...state.profile, timezone: 'Asia/Karachi', ...profile } }, new Date(now), { ...options, update: { code: 9, version: '2.1.0', from } });
    return { found: plan.alarms.filter((a) => a.kind === 'update'), groups: plan.groups };
  };
  const karachi = (at: number) => new Date(at + 5 * HOUR).toISOString().slice(0, 16);

  it('comes once, at ten in the morning', () => {
    const { found } = note(T0);
    expect(found).toHaveLength(1);
    expect(karachi(found[0].at)).toBe('2026-12-24T10:00');
    expect(found[0]).toMatchObject({ mode: 'notify', quiet: true, url: 'deepwork://update', title: 'DeepWork 2.1.0 is ready' });
    // found in the night: the same morning
    expect(karachi(note(Date.UTC(2026, 11, 23, 23, 0)).found[0].at)).toBe('2026-12-24T10:00');
  });

  it('stays until the update is done, but does not come again', () => {
    const later = note(T0, T0 + 30 * HOUR);
    expect(later.found).toEqual([]);
    expect(later.groups).toContain('update');
  });

  it('respects quiet hours, the language, and notifications that are off', () => {
    expect(karachi(note(T0, T0, { quiet_start: '22:00', quiet_end: '11:30' }).found[0].at)).toBe('2026-12-24T11:30');
    expect(note(T0, T0, { language: 'ur-Latn' }).found[0].title).toBe('DeepWork 2.1.0 aa gaya hai');
    expect(note(T0, T0, { notifications_enabled: false }).found).toEqual([]);
  });
});
