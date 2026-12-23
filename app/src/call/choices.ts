// The big buttons on a call. They do at once what you would otherwise say, and work without
// internet too.

import { finishReminder, goOffIn } from '../../modules/deepwork-call';
import { shownTitle } from '../lib/agenda';
import { ApiError } from '../lib/http';
import type { PhoneAlarm } from '../lib/plan';
import { closing, taken } from '../lib/say';
import { act } from '../lib/sync';
import { localTime } from '../lib/time';
import type { AppState } from '../lib/types';
import type { Pressed } from './engine';
import { WORDS } from './words';

export interface Choice {
  id: 'start' | 'snooze' | 'skip' | 'ok' | 'done' | 'again' | 'open';
  label: string;
  /** The one you most likely want. */
  main?: boolean;
  run(): Promise<Pressed>;
}

export function choicesFor(alarm: PhoneAlarm, state: AppState | null): Choice[] {
  const language = state?.profile.language ?? 'en';
  const words = WORDS[language].choices;
  const say = (key: Parameters<typeof closing>[0], url?: string): Pressed => ({ say: closing(key, language), url });

  const ok: Choice = { id: 'ok', label: words.ok, main: true, run: async () => say('ok') };
  const again: Choice = {
    id: 'again', label: words.again,
    // this call was answered, so the next one must not count as already seen
    run: async () => {
      goOffIn(600, { ...alarm, unless_answered: false });
      return say('again');
    },
  };

  if (alarm.about === 'day') return [ok, { id: 'open', label: words.open, run: async () => say('ok', 'deepwork://today') }];
  const done: Choice = {
    id: 'done', label: words.done, main: true,
    run: async () => {
      finishReminder(alarm);
      return say('done');
    },
  };
  if (alarm.about === 'note') return [done, again];
  const block = alarm.about === 'block' ? state?.blocks.find((b) => b.id === alarm.block_id) : undefined;
  if (!state || !block || !['planned', 'snoozed', 'missed'].includes(block.status)) return [ok];

  const skip: Choice = {
    id: 'skip', label: words.skip,
    run: async () => {
      await act(block.id, 'skip');
      return say('skip');
    },
  };
  if (block.kind === 'commitment') return [ok, again, skip];
  return [
    {
      id: 'start', label: words.start, main: true,
      run: async () => {
        await act(block.id, 'start');
        return say('start', `deepwork://focus/${block.id}`);
      },
    },
    {
      id: 'snooze', label: words.snooze,
      run: async () => {
        try {
          const moved = await act(block.id, 'snooze', { minutes: 10 });
          return { say: closing('snooze', language, localTime(moved.starts_at, state.profile.timezone)) };
        } catch (err) {
          if (!(err instanceof ApiError && err.code === 'clash')) throw err;
          const other = err.data.with as { title: string; kind: 'session' | 'commitment' } | undefined;
          return { ask: taken(other ? shownTitle(other, state.profile) : '', language) };
        }
      },
    },
    skip,
  ];
}
