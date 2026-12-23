// What the phone keeps so the app opens, reminds and calls without internet: the last state
// from the server, changes still to send, and this phone's own settings. Small JSON files in
// the app's private folder (localStorage in a browser).

import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

export type SavedName = 'state' | 'outbox' | 'phone' | 'uploads' | 'focus' | 'insights' | 'update';

const web = Platform.OS === 'web';
const key = (name: SavedName) => `deepwork.saved.${name}`;
const file = (name: SavedName, suffix = '') => new File(Paths.document, `${name}${suffix}.json`);

function parse<T>(from: File): T | null {
  try {
    return from.exists ? (JSON.parse(from.textSync()) as T) : null;
  } catch {
    return null;
  }
}

export function readSaved<T>(name: SavedName): T | null {
  try {
    if (web) {
      const raw = globalThis.localStorage?.getItem(key(name));
      return raw ? (JSON.parse(raw) as T) : null;
    }
    return parse<T>(file(name)) ?? parse<T>(file(name, '.new'));
  } catch {
    return null;
  }
}

export function writeSaved(name: SavedName, value: unknown): void {
  try {
    const text = JSON.stringify(value);
    if (web) {
      globalThis.localStorage?.setItem(key(name), text);
      return;
    }
    // Written beside the old one first: a phone that dies half way still has one of the two.
    const next = file(name, '.new');
    next.writeSync(text);
    next.moveSync(file(name), { overwrite: true });
  } catch (err) {
    console.warn(`could not save ${name}`, err);
  }
}

export function forgetSaved(...names: SavedName[]): void {
  for (const name of names) {
    try {
      if (web) globalThis.localStorage?.removeItem(key(name));
      else for (const f of [file(name), file(name, '.new')]) if (f.exists) f.delete();
    } catch (err) {
      console.warn(`could not remove ${name}`, err);
    }
  }
}
