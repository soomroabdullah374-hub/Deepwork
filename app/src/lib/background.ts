// The app's sync without a screen (the "DeepworkSync" task the phone starts, SyncService.kt):
// after a button on a reminder, a restart, and once a night, so the plan on the phone is fresh
// and what was pressed reaches the server.

import { getAuth } from './auth';
import { start } from './start';
import { phoneSettled, refresh, replan, takePressed } from './sync';

let running: Promise<void> | null = null;

async function run(): Promise<void> {
  await start();
  // With what the phone knows: right also without internet.
  takePressed();
  replan();
  if (getAuth().status === 'signed_in') await refresh().catch(() => undefined);
  await phoneSettled();
}

export function syncInBackground(): Promise<void> {
  running ??= run().finally(() => {
    running = null;
  });
  return running;
}
