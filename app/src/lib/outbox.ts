// Changes on their way to the server. Every start, finish, snooze… goes through here: saved on
// the phone first, then sent in order. Without internet they wait, also when the app closes.

import type { PendingAction } from './actions';
import { api } from './api';
import { ApiError } from './http';
import { readSaved, writeSaved } from './saved';

/** The server said no (the time is taken, the session is gone). */
export interface Refused {
  action: PendingAction;
  error: ApiError;
}

/** With an answer from the server that is an error of its own, it is tried this often. */
const TRIES = 5;

let queue: (PendingAction & { tries?: number })[] | null = null;
let sending: Promise<Refused[]> | null = null;
// sent since the app started: a button press handed over twice counts once
const settled = new Set<string>();

const load = () => (queue ??= readSaved<PendingAction[]>('outbox') ?? []);

function keep(next: PendingAction[]) {
  queue = next;
  writeSaved('outbox', next);
}

/** What the server does not know yet, oldest first. */
export const pending = (): PendingAction[] => load();

/** Returns the ones that are new. */
export function enqueue(actions: PendingAction[]): PendingAction[] {
  const known = new Set(load().map((a) => a.id));
  const fresh = actions.filter((a) => !known.has(a.id) && !settled.has(a.id));
  if (fresh.length) keep([...load(), ...fresh].sort((a, b) => a.at - b.at));
  return fresh;
}

const later = (err: ApiError) => err.status === 0 || err.status === 401 || err.status === 408 || err.status === 429;

async function send(): Promise<Refused[]> {
  const refused: Refused[] = [];
  for (;;) {
    const next = load()[0];
    if (!next) {
      sending = null; // at once, so what is added from now on gets a sending of its own
      return refused;
    }
    try {
      await api.blockAction(next.block_id, next.action, { ...next.body, at: new Date(next.at).toISOString() });
    } catch (err) {
      const tries = (next.tries ?? 0) + 1;
      if (!(err instanceof ApiError) || later(err) || (err.status >= 500 && tries < TRIES)) {
        if (err instanceof ApiError && err.status >= 500) keep(load().map((a) => (a.id === next.id ? { ...a, tries } : a)));
        sending = null;
        throw err;
      }
      refused.push({ action: next, error: err });
    }
    settled.add(next.id);
    keep(load().filter((a) => a.id !== next.id));
  }
}

/** Sends everything that waits. Throws when the server can't be reached; the rest stays. */
export function flush(): Promise<Refused[]> {
  if (!sending) {
    const run = send();
    // empty queue: it is already over
    if (load().length) sending = run;
    return run;
  }
  return sending;
}

/** The account is gone, and its changes with it. */
export function clearOutbox(): void {
  keep([]);
}
