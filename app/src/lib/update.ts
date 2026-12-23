// New versions of the app itself. GitHub keeps the releases, and a small file beside the newest
// one (made by scripts/release.mjs) says which it is. The phone fetches it, makes sure it is the
// right file and lets Android put it in place (modules/deepwork-call, Updates.kt).

import Constants from 'expo-constants';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import {
  askUpdate, fetchUpdate, installedVersion, type NewVersion, onPhoneChange, updateFetched, updateWhenIdle,
} from '../../modules/deepwork-call';
import { readSaved, writeSaved } from './saved';

const HOUR = 3_600_000;
/** How often GitHub is asked. */
const EVERY = 6 * HOUR;
/** Where Android can put it in place by itself, that gets two nights before a note asks. */
const NIGHTS = 48 * HOUR;

const FEED = (Constants.expoConfig?.extra as { updatesUrl?: string } | undefined)?.updatesUrl ?? '';

interface Saved {
  /** When GitHub last answered, and when it first named this version (epoch ms). */
  looked: number;
  found: number;
  next: NewVersion | null;
}

export interface UpdateState {
  /** Newer than what is on this phone. */
  next: NewVersion | null;
  /** Android brings it without a question, on Wi-Fi while the phone lies still. */
  byItself: boolean;
  /** `ready`: the file is here, and Android has asked or can ask. */
  step: 'none' | 'fetching' | 'ready';
  /** How much of the file is here, 0 to 1. */
  part: number;
  problem: 'offline' | 'space' | 'damaged' | 'page' | null;
}

let saved: Saved | null = null;
let state: UpdateState | null = null;
const listeners = new Set<() => void>();

/** What the feed says, or null when that makes no sense. The app itself has to lie beside it. */
export function readFeed(feed: unknown, from: string): NewVersion | null {
  const { code, version, url, size, sha256, min_sdk, news } = (feed ?? {}) as Partial<Record<keyof NewVersion, unknown>>;
  const site = from.slice(0, from.indexOf('/releases/') + '/releases/'.length);
  if (!Number.isSafeInteger(code) || !Number.isSafeInteger(size) || Number(size) <= 0) return null;
  if (typeof version !== 'string' || typeof url !== 'string' || !url.startsWith(site)) return null;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  return {
    code: Number(code), version, url, size: Number(size), sha256,
    min_sdk: Number(min_sdk) || 0,
    news: Array.isArray(news) ? news.filter((n) => typeof n === 'string').slice(0, 12) : [],
  };
}

const known = (): Saved => (saved ??= { looked: 0, found: 0, next: null, ...readSaved<Partial<Saved>>('update') });

/** Newer than this phone's, and made for its Android. */
const fits = (v: NewVersion | null): NewVersion | null =>
  v && v.code > (installedVersion()?.code ?? 0) && (Platform.OS !== 'android' || v.min_sdk <= Number(Platform.Version)) ? v : null;

export const updateState = (): UpdateState => (state ??= { next: fits(known().next), byItself: false, step: 'none', part: 0, problem: null });

function set(patch: Partial<UpdateState>) {
  state = { ...updateState(), ...patch };
  listeners.forEach((l) => l());
}

export function useUpdate(): UpdateState {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, updateState);
}

async function ask(): Promise<NewVersion | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 10_000);
  try {
    const answer = await fetch(FEED, { signal: stop.signal });
    return answer.ok ? readFeed(await answer.json(), FEED) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks GitHub for the newest version, `always` or when the last time is some hours ago. With one
 * that Android may bring by itself, that is set up here too.
 */
export async function lookForUpdate(always = false): Promise<'new' | 'newest' | 'offline'> {
  if (!installedVersion() || !FEED) return 'newest';
  let answer: 'ok' | 'offline' = 'ok';
  if (always || Date.now() - known().looked > EVERY) {
    const feed = await ask();
    if (feed) {
      const found = feed.code === known().next?.code ? known().found : Date.now();
      saved = { looked: Date.now(), found, next: feed };
      writeSaved('update', saved);
    } else {
      answer = 'offline';
    }
  }
  const next = fits(known().next);
  const byItself = next !== null && updateWhenIdle(next);
  const before = updateState();
  if (next?.code !== before.next?.code) set({ next, byItself, step: 'none', part: 0, problem: null });
  else if (byItself !== before.byItself) set({ byItself });
  return answer === 'offline' ? 'offline' : next ? 'new' : 'newest';
}

/** Fetches it, unless it is here already, and has Android ask whether to put it in place. */
export async function startUpdate(): Promise<void> {
  const { next, step } = updateState();
  if (!next || step === 'fetching') return;
  set({ step: 'fetching', part: 0, problem: null });
  const off = onPhoneChange((what) => what === 'update' && set({ part: Math.min(1, updateFetched() / next.size) }));
  const answer = await fetchUpdate(next).catch(() => 'offline' as const);
  off();
  if (answer !== 'ok') return set({ step: 'none', problem: answer });
  set({ step: 'ready', part: 1, problem: askUpdate(next) ? null : 'page' });
}

/** For the plan: the phone says once that a new version is there, some time after `from`. */
export function updateNote(): { code: number; version: string; from: number } | null {
  const { next, byItself } = updateState();
  return next && { code: next.code, version: next.version, from: known().found + (byItself ? NIGHTS : 0) };
}

/** "50 MB". */
export const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
