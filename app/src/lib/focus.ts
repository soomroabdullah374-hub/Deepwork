// The clock of a running focus session. It ends when the plan says so; a break moves that end,
// and its minutes don't count. The plan knows nothing of breaks, so they are kept here, saved
// on the phone: closing the app does not lose them.

import { useSyncExternalStore } from 'react';
import { forgetSaved, readSaved, writeSaved } from './saved';
import type { Block } from './types';

export interface Pause {
  block_id: string;
  /** All breaks that are over, ms. */
  ms: number;
  /** The break that is on now, since when (epoch ms). */
  since: number | null;
  /** The end only moves in whole minutes: it is this much later than it should be, ms. */
  over: number;
}

const MIN = 60_000;
/** The server takes this much at once. */
const MOST = 240;

let pause: Pause | null | undefined;
const listeners = new Set<() => void>();

const current = (): Pause | null => (pause === undefined ? (pause = readSaved<Pause>('focus')) : pause);

function keep(next: Pause | null) {
  pause = next;
  if (next) writeSaved('focus', next);
  else forgetSaved('focus');
  listeners.forEach((l) => l());
}

export function pauseOf(blockId: string): Pause | null {
  const p = current();
  return p?.block_id === blockId ? p : null;
}

export function usePause(blockId: string): Pause | null {
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, current);
  return pauseOf(blockId);
}

/** The session that is on a break now. */
export const onBreak = (): { block_id: string; since: number } | null => {
  const p = current();
  return p?.since ? { block_id: p.block_id, since: p.since } : null;
};

export function takeBreak(blockId: string, at = Date.now()): void {
  const p = pauseOf(blockId);
  if (!p?.since) keep({ block_id: blockId, ms: p?.ms ?? 0, since: at, over: p?.over ?? 0 });
}

/** The break is over. Returns the whole minutes the end has to move (0: none). */
export function endBreak(blockId: string, at = Date.now()): number {
  const p = pauseOf(blockId);
  if (!p?.since) return 0;
  const length = Math.max(0, at - p.since);
  const owed = length - p.over;
  const minutes = Math.min(MOST, Math.max(0, Math.ceil(owed / MIN)));
  keep({ ...p, ms: p.ms + length, since: null, over: Math.max(0, minutes * MIN - owed) });
  return minutes;
}

/** The end could not move that far (something else begins there). */
export function endMoved(blockId: string): void {
  const p = pauseOf(blockId);
  if (p) keep({ ...p, over: 0 });
}

export const forgetBreaks = (): void => {
  if (current()) keep(null);
};

/** When the timer reaches zero, epoch ms. */
export const zeroAt = (block: Block): number => new Date(block.ends_at).getTime() - (pauseOf(block.id)?.over ?? 0);

/** Left on the timer; below zero once the time is up. */
export const leftMs = (block: Block, at = Date.now()): number => zeroAt(block) - (pauseOf(block.id)?.since ?? at);

/** What counts as focused until `at`: since the start, without breaks, up to the end. */
export function focusedMs(block: Block, at = Date.now()): number {
  const p = pauseOf(block.id);
  const from = new Date(block.started_at ?? block.starts_at).getTime();
  const stop = Math.min(p?.since ?? at, zeroAt(block));
  return Math.max(0, stop - from - (p?.ms ?? 0));
}

export const focusedMinutes = (block: Block, at = Date.now()): number => Math.round(focusedMs(block, at) / MIN);

/** "10 more minutes" counts from now once the time was up. */
export function extension(block: Block, minutes: number, at = Date.now()): number {
  const past = Math.max(0, at - new Date(block.ends_at).getTime());
  return Math.min(MOST, minutes + Math.ceil(past / MIN));
}
