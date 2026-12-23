// Keeps four things in step: what the server knows, the copy saved on the phone, what the
// screens show and the alarms set with Android. What is shown is always the last word of the
// server plus the changes it has not got yet, so everything also works without internet.

import * as Crypto from 'expo-crypto';
import { forgetPressed, type PressedButton, pressedButtons } from '../../modules/deepwork-call';
import { applyAction, applyAll, type BlockAction, type PendingAction, settle } from './actions';
import { api } from './api';
import { onAccountReset } from './auth';
import { showBanner } from './banner';
import { queryClient, STATE_KEY } from './cache';
import { ApiError } from './http';
import { clearOutbox, enqueue, flush, pending, type Refused, whenSent } from './outbox';
import { forgetPhone, reportPhone, setPhone } from './phone';
import { forgetSaved, readSaved, writeSaved } from './saved';
import type { AppState, Block } from './types';

/** Of the saved copy. An app that expects another shape fetches anew. */
const SHAPE = 1;
interface Saved {
  shape: number;
  at: number;
  state: AppState;
}

let server: AppState | null = null;
let savedAt = 0;
let latest = 0;
let settling: Promise<unknown> = Promise.resolve();

const save = () => server && writeSaved('state', { shape: SHAPE, at: savedAt, state: server } satisfies Saved);

/** The server's last word with the waiting changes on top. */
const now = (): AppState | null => (server ? settle(applyAll(server, pending()).state) : null);

function show(state: AppState, updatedAt?: number) {
  queryClient.setQueryData(STATE_KEY, state, updatedAt ? { updatedAt } : undefined);
  settling = setPhone(state);
}

/** The phone has its alarms and the server knows about them (as far as it could be told). */
export const phoneSettled = async (): Promise<void> => {
  await settling;
};

/** What was saved last, at once. Called when the app starts, on screen or not. */
export function openSaved(): boolean {
  if (server) return true;
  const saved = readSaved<Saved>('state');
  if (saved?.shape !== SHAPE || !saved.state?.profile) return false;
  server = saved.state;
  savedAt = saved.at;
  show(now()!, saved.at);
  return true;
}

// The server took a change: it becomes part of what the server knows, even if fetching the
// whole state has to wait.
whenSent((action, block) => {
  if (!server) return;
  const out = applyAction(server, action);
  if ('state' in out) server = out.state;
  if (block?.id) server = { ...server, blocks: server.blocks.map((b) => (b.id === block.id ? { ...b, ...block } : b)) };
  save();
});

function tell(refused: Refused[]) {
  for (const { action, error } of refused) {
    const title = server?.blocks.find((b) => b.id === action.block_id)?.title;
    showBanner(title ? `${title}: ${error.message}` : error.message, 'danger', 5000);
  }
}

/** The query behind every screen: sends what waits, takes the server's state, sets the phone. */
export async function fetchState(): Promise<AppState> {
  const mine = ++latest;
  takePressed();
  tell(await flush());
  const next = await api.state();
  if (mine !== latest) return now() ?? next; // a newer fetch is on its way: this one is from before
  server = next;
  savedAt = Date.now();
  save();
  const state = now()!;
  settling = setPhone(state).then(() => reportPhone());
  return state;
}

/** Fetches now, sharing a fetch that is already on its way. */
export const refresh = (): Promise<AppState> =>
  queryClient.fetchQuery({ queryKey: STATE_KEY, queryFn: fetchState, staleTime: 0, retry: false });

/** Sends what waits in the background and takes the result; without internet it stays queued. */
export async function push(): Promise<void> {
  try {
    tell(await flush());
    await queryClient.cancelQueries({ queryKey: STATE_KEY });
    await refresh();
  } catch {
    // the next fetch sends it
  }
}

/**
 * A change to a session or commitment. It counts at once, also without internet: screens and
 * alarms follow right away, the server as soon as it can be reached.
 */
export async function act(blockId: string, action: BlockAction, body: PendingAction['body'] = {}): Promise<Block> {
  const change: PendingAction = { id: Crypto.randomUUID(), block_id: blockId, action, body, at: Date.now() };
  const state = now();
  const out = state ? applyAction(state, change) : null;
  if (out && 'clash' in out) {
    const { clash } = out;
    throw new ApiError(409, 'clash', 'That time is taken.', {
      with: { id: clash.id, title: clash.title, kind: clash.kind, starts_at: clash.starts_at, ends_at: clash.ends_at },
    });
  }
  enqueue([change]);
  const after = now();
  if (after) show(after);
  void push();
  return after?.blocks.find((b) => b.id === blockId) as Block;
}

/** Buttons pressed on reminders and calls while the app was closed. True when there were any. */
export function takePressed(): boolean {
  const pressed = pressedButtons();
  if (!pressed.length) return false;
  const fresh = enqueue(
    pressed.map(
      (p: PressedButton): PendingAction => ({
        id: p.id, block_id: p.block_id, action: p.type, body: p.minutes ? { minutes: p.minutes } : {}, at: p.at,
      }),
    ),
  );
  forgetPressed(pressed.map((p) => p.id));
  const state = now();
  if (fresh.length && state) show(state);
  return fresh.length > 0;
}

/** Sets the alarms again from what is known (a setting of this phone changed). */
export function replan(): void {
  const state = now();
  if (state) settling = setPhone(state);
}

// The account is gone: nothing of it stays, and nothing may ring any more.
onAccountReset(() => {
  latest++;
  server = null;
  clearOutbox();
  forgetSaved('state', 'outbox', 'uploads');
  queryClient.clear();
  forgetPhone();
});
