// What has to be there before anything is drawn or rung, the same for every way in: the app
// itself, a call over the lock screen, and the sync that runs without a screen.

import { bootstrap } from './auth';
import { loadPrefs } from './prefs';
import { openSaved } from './sync';

let started: Promise<void> | null = null;

/** The saved plan is there at once; the promise waits for this phone's account and its theme. */
export function start(): Promise<void> {
  if (!started) {
    openSaved();
    started = Promise.all([loadPrefs(), bootstrap()]).then(() => undefined);
  }
  return started;
}
