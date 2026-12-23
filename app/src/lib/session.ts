// What the screens do with a session beyond a single change: breaks (the timer stands still,
// nothing rings for it, and the end moves by as long as the break took), and saying in words
// why a change could not be made.

import { shownTitle } from './agenda';
import { clockRange } from './clock';
import { endBreak, endMoved, takeBreak } from './focus';
import { ApiError, errorMessage } from './http';
import { act, replan } from './sync';
import type { Block, Clash, Profile } from './types';

/** What holds the time a change asked for, when that is why it failed. */
export const clashOf = (err: unknown): Clash | null => (err instanceof ApiError && err.code === 'clash' ? ((err.data.with as Clash | undefined) ?? null) : null);

type Shown = Pick<Profile, 'hide_titles' | 'language' | 'timezone'>;

/** "Gym is planned for 8:00–9:00 PM." */
export function clashLine(clash: Clash, profile: Shown): string {
  const title = shownTitle({ title: clash.title, kind: clash.kind === 'session' ? 'session' : 'commitment' }, profile);
  return `${title} is planned for ${clockRange(clash.starts_at, clash.ends_at, profile.timezone)}.`;
}

/** Why a change could not be made. */
export function whyNot(err: unknown, profile: Shown): string {
  const clash = clashOf(err);
  return clash ? clashLine(clash, profile) : errorMessage(err);
}

export function pauseSession(blockId: string): void {
  takeBreak(blockId);
  replan();
}

/** Goes on. Returns what is planned right after it, when that kept the end from moving all the way. */
export async function resumeSession(block: Block): Promise<Clash | null> {
  const minutes = endBreak(block.id);
  if (!minutes) {
    replan();
    return null;
  }
  try {
    await act(block.id, 'extend', { minutes });
    return null;
  } catch (err) {
    const next = clashOf(err);
    if (!next) throw err;
    endMoved(block.id);
    const room = Math.floor((new Date(next.starts_at).getTime() - new Date(block.ends_at).getTime()) / 60_000);
    if (room > 0) await act(block.id, 'extend', { minutes: room });
    else replan();
    return next;
  }
}
