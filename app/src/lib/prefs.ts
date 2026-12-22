// Small on-device preferences: theme (so the first frame uses it), how this phone rings, and
// one-time flags.

import { useSyncExternalStore } from 'react';
import { readSaved, writeSaved } from './saved';
import { getItem, setItem } from './storage';
import type { ThemePreference } from './theme';

const THEME_KEY = 'deepwork.theme';
let theme: ThemePreference = 'auto';
const listeners = new Set<() => void>();

export async function loadPrefs() {
  const saved = await getItem(THEME_KEY).catch(() => null);
  if (saved === 'light' || saved === 'dark' || saved === 'auto') setTheme(saved, false);
}

export function setTheme(next: ThemePreference, persist = true) {
  if (next === theme) return;
  theme = next;
  listeners.forEach((l) => l());
  if (persist) setItem(THEME_KEY, next).catch(() => undefined);
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => theme,
  );
}

export async function getFlag(name: string): Promise<boolean> {
  return (await getItem(`deepwork.flag.${name}`).catch(() => null)) === '1';
}

export async function setFlag(name: string) {
  await setItem(`deepwork.flag.${name}`, '1').catch(() => undefined);
}

/** Of this phone only; another phone on the same account has its own. */
export interface PhonePrefs {
  /** Calls ring aloud even when the phone is on silent or vibrate. */
  ringOnSilent: boolean;
  /** An unanswered call comes once more after 5 minutes. */
  callTwice: boolean;
  /** Settings pages of the phone's maker that can't be read back: the person ticked them off. */
  ticked: string[];
  /** When the setup screen was last put away without everything in order (epoch ms). */
  setupLater: number;
}

const PHONE_DEFAULTS: PhonePrefs = { ringOnSilent: false, callTwice: true, ticked: [], setupLater: 0 };
let phone: PhonePrefs | null = null;
const phoneListeners = new Set<() => void>();

export const phonePrefs = (): PhonePrefs => (phone ??= { ...PHONE_DEFAULTS, ...readSaved<Partial<PhonePrefs>>('phone') });

export function setPhonePrefs(patch: Partial<PhonePrefs>) {
  phone = { ...phonePrefs(), ...patch };
  writeSaved('phone', phone);
  phoneListeners.forEach((l) => l());
}

export function usePhonePrefs(): PhonePrefs {
  return useSyncExternalStore((l) => {
    phoneListeners.add(l);
    return () => phoneListeners.delete(l);
  }, phonePrefs);
}
