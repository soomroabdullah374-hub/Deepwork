// The conversation of a call: DeepWork speaks first, listens until you pause, answers, and so
// on until one of you hangs up. No screen and no phone parts in here (they come in as `io`),
// so every way a call can go is tested.

import { type Line, line } from '../lib/conversation';
import { ApiError } from '../lib/http';
import { type CallLanguage, LINE_BAD, NO_INTERNET, NO_MICROPHONE, SAY_AGAIN } from '../lib/say';
import type { CallLine, CallPending, CallTurn } from '../lib/types';

/** `waiting`: it can't hear you, the buttons decide. */
export type CallPhase = 'speaking' | 'listening' | 'thinking' | 'waiting' | 'ended';

export interface CallView {
  phase: CallPhase;
  muted: boolean;
  /** No internet or no microphone: only the buttons work. */
  deaf: boolean;
  /** DeepWork's last words, and yours. */
  said: string;
  heard: string;
  /** The kinds of change this call saved, in order. */
  saved: string[];
}

export interface CallIo {
  /** Says it; done when the voice is, or when it was cut short with hush(). */
  speak(line: Line): Promise<void>;
  hush(): void;
  /** Listens until you pause: the recording, null when you said nothing, undefined when it was cancelled. */
  record(): Promise<string | null | undefined>;
  /** Ends your turn now. */
  send(): void;
  cancel(): void;
  ask(turn: { clip: string; history: CallLine[]; pending: CallPending | null }): Promise<CallTurn>;
  /** The plan of a day (today when null), as it is read out. */
  plan(date: string | null): Line;
  /** The server changed the plan. */
  changed(): void;
  /** You are done with what this call is about, a reminder of your own. */
  finished(): void;
  /** Closes the call; with a url the app opens there. */
  hangUp(url: string | null): void;
}

/** What a button does: say something and hang up, or ask something and go on talking. */
export type Pressed = { say: Line; url?: string | null } | { ask: Line };

export interface Call {
  /** The circle: cuts DeepWork short, ends your turn, or tries again. */
  tap(): void;
  mute(on: boolean): void;
  press(run: () => Promise<Pressed>): Promise<void>;
  hangUp(): void;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Lets the speaker go quiet before the microphone opens. */
const BEFORE_LISTENING = 350;
/** After the last word, before the screen closes. */
const BEFORE_CLOSING = 900;
/** With only the buttons left: nobody is there any more. */
const NOBODY = 60_000;

export function startCall({ io, language, opening, online, show }: {
  io: CallIo;
  language: CallLanguage;
  opening: Line;
  /** Whether the server could be reached a moment ago; null: not known yet. */
  online: () => boolean | null;
  show: (view: CallView) => void;
}): Call {
  let view: CallView = { phase: 'speaking', muted: false, deaf: false, said: '', heard: '', saved: [] };
  let history: CallLine[] = [];
  let pending: CallPending | null = null;
  let url: string | null = null;
  let quietTurns = 0;
  let trouble = 0;
  let ended = false;
  // Whoever holds the current number speaks and listens; a button takes it away from the rest.
  let current = 0;
  let unmuted: (() => void) | null = null;
  let nobody: ReturnType<typeof setTimeout> | undefined;

  const set = (patch: Partial<CallView>) => {
    view = { ...view, ...patch };
    show(view);
  };
  const over = (mine: number) => ended || mine !== current;

  const say = async (l: Line) => {
    history = [...history, { who: 'agent', text: l.text }];
    set({ phase: 'speaking', said: l.text });
    await io.speak(l);
  };

  const finish = () => {
    if (ended) return;
    ended = true;
    clearTimeout(nobody);
    io.hush();
    io.cancel();
    set({ phase: 'ended' });
    setTimeout(() => io.hangUp(url), BEFORE_CLOSING);
  };

  /** It can't hear you: say why and leave it to the buttons. */
  const giveUpListening = async (mine: number, why: Line) => {
    set({ deaf: true });
    await say(why);
    if (over(mine)) return;
    set({ phase: 'waiting' });
    nobody = setTimeout(finish, NOBODY);
  };

  /** The next thing you say. undefined: muted, or something else took over meanwhile. */
  const listen = async (mine: number): Promise<string | null | undefined> => {
    set({ phase: 'listening' });
    if (view.muted) {
      await new Promise<void>((resolve) => (unmuted = resolve));
      if (over(mine)) return undefined;
    }
    await wait(BEFORE_LISTENING);
    return over(mine) || view.muted ? undefined : await io.record();
  };

  const converse = async (first: Line | null) => {
    const mine = ++current;
    clearTimeout(nobody);
    set({ deaf: false });
    if (first) {
      await say(first);
      if (!over(mine) && online() === false) return await giveUpListening(mine, NO_INTERNET[language]);
    }

    while (!over(mine)) {
      let clip: string | null | undefined;
      try {
        clip = await listen(mine);
      } catch {
        if (over(mine)) return;
        return await giveUpListening(mine, NO_MICROPHONE[language]);
      }
      if (over(mine)) return;
      if (clip === undefined) continue;

      let turn: CallTurn | null = null;
      if (clip) {
        set({ phase: 'thinking' });
        try {
          turn = await io.ask({ clip, history, pending });
        } catch (err) {
          if (over(mine)) return;
          if (err instanceof ApiError && err.code === 'offline') return await giveUpListening(mine, NO_INTERNET[language]);
          trouble += 1;
          if (trouble > 1) return await giveUpListening(mine, LINE_BAD[language]);
          await say(SAY_AGAIN[language]);
          continue;
        }
        if (over(mine)) return;
      }

      if (!turn || turn.silent) {
        // "Hello?" once, then it leaves it for the app
        quietTurns += 1;
        if (quietTurns > 1) {
          await say(line('callLater', language));
          if (!over(mine)) finish();
          return;
        }
        await say(line('hello', language));
        continue;
      }

      quietTurns = 0;
      trouble = 0;
      pending = turn.pending;
      if (turn.heard) {
        history = [...history, { who: 'user', text: turn.heard }];
        set({ heard: turn.heard });
      }
      const { action } = turn;
      if (turn.changed) {
        set({ saved: [...view.saved, action?.type ?? 'change'] });
        io.changed();
      }
      if (action?.type === 'start' && action.ok && action.block_id) url = `deepwork://focus/${action.block_id}`;
      if ((action?.type === 'done' || action?.type === 'skip') && action.ok && !action.block_id) io.finished();
      if (turn.reply) await say({ text: turn.reply.text, tts: turn.reply.voice, language: turn.reply.language });
      if (over(mine)) return;
      if (action?.type === 'plan') {
        await say(io.plan(action.date ?? null));
        if (over(mine)) return;
      }
      if (turn.end_call) return finish();
    }
  };

  void converse(opening);

  return {
    tap() {
      if (view.phase === 'speaking') io.hush();
      else if (view.phase === 'listening' && !view.muted) io.send();
      else if (view.phase === 'waiting') {
        trouble = 0;
        void converse(null);
      }
    },
    mute(on) {
      if (ended || on === view.muted) return;
      set({ muted: on });
      if (on) {
        if (view.phase === 'listening') io.cancel();
      } else {
        unmuted?.();
        unmuted = null;
      }
    },
    async press(run) {
      if (ended) return;
      const mine = ++current;
      clearTimeout(nobody);
      io.hush();
      io.cancel();
      const out = await run().catch(() => null);
      if (over(mine)) return;
      if (!out) return void converse(null);
      if ('ask' in out) return void converse(out.ask);
      url = out.url ?? url;
      await say(out.say);
      if (!over(mine)) finish();
    },
    hangUp: finish,
  };
}
