// What stands on the call screen, in the language DeepWork speaks to you.

import type { CallLanguage } from '../lib/say';
import type { Choice } from './choices';

interface CallWords {
  call: string;
  status: Record<'speaking' | 'listening' | 'muted' | 'thinking' | 'waiting' | 'ended', string>;
  mute: string;
  unmute: string;
  hangUp: string;
  circle: string;
  you: string;
  inPlan: string;
  saved: Record<string, string>;
  /** What you could say, until you have said something. */
  hints: Record<'session' | 'commitment' | 'day' | 'note' | 'test', string>;
  choices: Record<Choice['id'], string>;
  now: string;
}

export const WORDS: Record<CallLanguage, CallWords> = {
  en: {
    call: 'DeepWork call',
    status: {
      speaking: 'DeepWork is speaking', listening: 'Listening… just talk', muted: 'Muted', thinking: 'One moment…',
      waiting: 'Please use the buttons', ended: 'Call ended',
    },
    mute: 'Mute', unmute: 'Unmute', hangUp: 'End call', circle: 'Done talking', you: 'You', inPlan: 'Saved in your plan',
    saved: {
      start: 'started', snooze: 'a little later', move: 'moved', skip: 'skipped', done: 'marked done', add: 'added', remind: 'call set', change: 'changed',
    },
    hints: {
      session: 'Try “start”, “20 minutes later” or “tomorrow at 6”.',
      commitment: 'Try “okay” or “make it 3 pm”.',
      day: 'Try “move the gym to 7” or “call me at 5”.',
      note: 'Try “okay” or “again in 20 minutes”.',
      test: 'Try “what is on my plan today?”',
    },
    choices: { start: 'Start now', snooze: '10 min later', skip: 'Not today', ok: 'OK', done: 'Done', again: 'Again in 10 min', open: 'Open the plan' },
    now: 'now',
  },
  'ur-Latn': {
    call: 'DeepWork ki call',
    status: {
      speaking: 'Suniye…', listening: 'Boliye…', muted: 'Mic band hai', thinking: 'Ek lamha…',
      waiting: 'Neeche ke button se batayein', ended: 'Call khatam',
    },
    mute: 'Mic band', unmute: 'Mic kholein', hangUp: 'Call khatam', circle: 'Baat poori hui', you: 'Aap', inPlan: 'Plan mein save',
    saved: {
      start: 'shuru', snooze: 'thori der baad', move: 'waqt badla', skip: 'aaj nahi', done: 'mukammal', add: 'naya kaam', remind: 'call set', change: 'tabdeeli',
    },
    hints: {
      session: 'Jaise: “shuru karo”, “20 minute baad” ya “kal 6 baje”.',
      commitment: 'Jaise: “theek hai” ya “3 baje kar do”.',
      day: 'Jaise: “gym 7 baje kar do” ya “5 baje call karna”.',
      note: 'Jaise: “theek hai” ya “20 minute baad phir”.',
      test: 'Jaise: “mera aaj ka plan kya hai?”',
    },
    choices: { start: 'Shuru karein', snooze: '10 minute baad', skip: 'Aaj nahi', ok: 'Theek hai', done: 'Ho gaya', again: '10 minute baad phir', open: 'Plan kholein' },
    now: 'abhi',
  },
};
