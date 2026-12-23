import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Line } from '../../lib/conversation';
import { ApiError } from '../../lib/http';
import type { CallTurn } from '../../lib/types';
import { type Call, type CallIo, type CallView, startCall } from '../engine';

const same = (text: string): Line => ({ text, tts: text });
const turn = (over: Partial<CallTurn> = {}): CallTurn => ({
  heard: 'theek hai', reply: { text: 'Ji.', voice: 'جی۔', language: 'ur-Latn' }, pending: null, ...over,
});
const offline = new ApiError(0, 'offline', 'no internet');
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

type Recording = { resolve(clip: string | null | undefined): void; reject(e: unknown): void };
let spoken: string[];
let recordings: Recording[];
let speaking: (() => void) | null;
let io: jest.Mocked<CallIo>;
let views: CallView[];
let call: Call;
const view = () => views[views.length - 1];
/** What you say: ends the recording that is running. */
const talk = async (clip: string | null = 'clip') => {
  recordings[recordings.length - 1].resolve(clip);
  await flush();
};

beforeEach(() => {
  jest.useFakeTimers();
  spoken = [];
  recordings = [];
  speaking = null;
  views = [];
  io = {
    speak: jest.fn(async (l: Line) => void spoken.push(l.text)),
    hush: jest.fn(() => speaking?.()),
    record: jest.fn(() => new Promise((resolve, reject) => recordings.push({ resolve, reject }))),
    send: jest.fn(),
    cancel: jest.fn(() => recordings[recordings.length - 1]?.resolve(undefined)),
    ask: jest.fn(async () => turn()),
    plan: jest.fn((date: string | null) => same(`Plan of ${date ?? 'today'}. Kuch badalna hai?`)),
    changed: jest.fn(),
    finished: jest.fn(),
    hangUp: jest.fn(),
  } as unknown as jest.Mocked<CallIo>;
});

const begin = async (online: boolean | null = true) => {
  call = startCall({ io, language: 'ur-Latn', opening: same('Assalam-o-alaikum. Aap tayyar hain?'), online: () => online, show: (v) => views.push(v) });
  await flush();
  await jest.advanceTimersByTimeAsync(400);
};

describe('a call', () => {
  it('speaks first, listens, answers and hangs up after the goodbye', async () => {
    io.ask
      .mockResolvedValueOnce(turn({ heard: 'kal 6 baje rakh do', reply: { text: 'Theek hai, kal 6 baje. Aur kuch?', voice: '-', language: 'ur-Latn' }, changed: true, action: { type: 'move', ok: true } }))
      .mockResolvedValueOnce(turn({ heard: 'nahi', reply: { text: 'Allah Hafiz.', voice: '-', language: 'ur-Latn' }, end_call: true }));
    await begin();
    expect(spoken).toEqual(['Assalam-o-alaikum. Aap tayyar hain?']);
    expect(view().phase).toBe('listening');

    await talk('one');
    // the server knows what was said so far, the opening included
    expect(io.ask).toHaveBeenLastCalledWith({ clip: 'one', history: [{ who: 'agent', text: 'Assalam-o-alaikum. Aap tayyar hain?' }], pending: null });
    expect(view()).toMatchObject({ heard: 'kal 6 baje rakh do', saved: ['move'] });
    expect(io.changed).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(400);
    await talk('two');
    expect(io.ask.mock.calls[1][0].history).toEqual([
      { who: 'agent', text: 'Assalam-o-alaikum. Aap tayyar hain?' },
      { who: 'user', text: 'kal 6 baje rakh do' },
      { who: 'agent', text: 'Theek hai, kal 6 baje. Aur kuch?' },
    ]);
    expect(view().phase).toBe('ended');
    await jest.advanceTimersByTimeAsync(2000);
    expect(io.hangUp).toHaveBeenCalledTimes(1);
    expect(io.hangUp).toHaveBeenCalledWith(null);
  });

  it('opens the timer when a session was started on the call', async () => {
    io.ask.mockResolvedValueOnce(turn({ action: { type: 'start', ok: true, block_id: 'b7' }, changed: true, end_call: true }));
    await begin();
    await talk();
    await jest.advanceTimersByTimeAsync(2000);
    expect(io.hangUp).toHaveBeenCalledWith('deepwork://focus/b7');
  });

  it('opens the timer too when that session was already running', async () => {
    io.ask.mockResolvedValueOnce(turn({ action: { type: 'start', ok: true, block_id: 'b7' }, changed: false, end_call: true }));
    await begin();
    await talk();
    expect(io.changed).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2000);
    expect(io.hangUp).toHaveBeenCalledWith('deepwork://focus/b7');
  });

  it('done or not today, about a reminder of your own: the phone keeps quiet about it from now on', async () => {
    io.ask
      .mockResolvedValueOnce(turn({ action: { type: 'done', ok: true, block_id: 'b7' }, changed: true }))
      .mockResolvedValueOnce(turn({ action: { type: 'done', ok: false, block_id: null } }))
      .mockResolvedValueOnce(turn({ action: { type: 'done', ok: true, block_id: null, finished: true }, end_call: true }));
    await begin();
    await talk();
    expect(io.finished).not.toHaveBeenCalled(); // that one is on the plan
    await jest.advanceTimersByTimeAsync(400);
    await talk();
    expect(io.finished).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(400);
    await talk();
    expect(io.finished).toHaveBeenCalledTimes(1);
  });

  it('reads out the day you ask about, and listens again', async () => {
    io.ask
      .mockResolvedValueOnce(turn({ heard: 'kal ka plan?', reply: { text: 'Ji, suniye.', voice: '-', language: 'ur-Latn' }, action: { type: 'plan', ok: true, date: '2026-10-26' } }))
      .mockResolvedValueOnce(turn({ heard: 'and today?', reply: { text: 'Sure.', voice: 'Sure.', language: 'en' }, action: { type: 'plan', ok: true, date: null } }));
    await begin();
    await talk();
    expect(spoken.slice(1)).toEqual(['Ji, suniye.', 'Plan of 2026-10-26. Kuch badalna hai?']);
    await jest.advanceTimersByTimeAsync(400);
    expect(view().phase).toBe('listening');
    // the server hears what was read out, so "the second one" makes sense
    await talk();
    expect(io.ask.mock.calls[1][0].history.map((h) => h.text)).toContain('Plan of 2026-10-26. Kuch badalna hai?');
    expect(spoken.slice(3)).toEqual(['Sure.', 'Plan of today. Kuch badalna hai?']);
    // and each line in its own language
    expect(io.speak.mock.calls.map(([l]) => l.language)).toEqual([undefined, 'ur-Latn', undefined, 'en', undefined]);
  });

  it('a tap during the plan stops it', async () => {
    io.ask.mockResolvedValueOnce(turn({ action: { type: 'plan', ok: true, date: null } }));
    await begin();
    io.speak.mockImplementationOnce(async (l) => void spoken.push(l.text)).mockImplementationOnce((l) => new Promise((resolve) => {
      spoken.push(l.text);
      speaking = () => resolve();
    }));
    await talk();
    expect(view()).toMatchObject({ phase: 'speaking', said: 'Plan of today. Kuch badalna hai?' });
    call.tap();
    await flush();
    await jest.advanceTimersByTimeAsync(400);
    expect(view().phase).toBe('listening');
  });

  it('asks once whether you are there, then leaves it', async () => {
    await begin();
    await talk(null);
    expect(spoken[1]).toBe('Hello? Aap sun rahe hain?');
    await jest.advanceTimersByTimeAsync(400);
    io.ask.mockResolvedValueOnce(turn({ silent: true, reply: undefined }));
    await talk('noise');
    expect(spoken[2]).toContain('Allah Hafiz');
    expect(view().phase).toBe('ended');
  });

  it('lets you cut in: a tap ends its sentence, a tap ends yours', async () => {
    io.speak.mockImplementationOnce((l) => new Promise((resolve) => {
      spoken.push(l.text);
      speaking = () => resolve();
    }));
    await begin();
    expect(view().phase).toBe('speaking');
    call.tap();
    await flush();
    await jest.advanceTimersByTimeAsync(400);
    expect(view().phase).toBe('listening');
    call.tap();
    expect(io.send).toHaveBeenCalledTimes(1);
  });

  it('muted, it waits; unmuted, it listens again', async () => {
    await begin();
    call.mute(true);
    await flush();
    expect(io.cancel).toHaveBeenCalled();
    expect(view()).toMatchObject({ phase: 'listening', muted: true });
    await jest.advanceTimersByTimeAsync(5000);
    expect(io.record).toHaveBeenCalledTimes(1);
    call.mute(false);
    await flush();
    await jest.advanceTimersByTimeAsync(400);
    expect(io.record).toHaveBeenCalledTimes(2);
    expect(io.ask).not.toHaveBeenCalled();
  });
});

describe('when something is in the way', () => {
  it('without internet it says so right after the opening and waits for a button', async () => {
    await begin(false);
    expect(spoken).toHaveLength(2);
    expect(spoken[1]).toContain('internet nahi hai');
    expect(view()).toMatchObject({ phase: 'waiting', deaf: true });
    expect(io.record).not.toHaveBeenCalled();
    // nobody there
    await jest.advanceTimersByTimeAsync(61_000);
    expect(io.hangUp).toHaveBeenCalledWith(null);
  });

  it('says so when the line breaks while you talk; a tap tries again', async () => {
    io.ask.mockRejectedValueOnce(offline);
    await begin(null);
    await talk();
    expect(spoken[1]).toContain('internet nahi hai');
    call.tap();
    await flush();
    await jest.advanceTimersByTimeAsync(400);
    expect(view()).toMatchObject({ phase: 'listening', deaf: false });
    await talk();
    expect(spoken[2]).toBe('Ji.');
  });

  it('asks you to repeat once when the server stumbles, then points to the buttons', async () => {
    io.ask.mockRejectedValue(new ApiError(500, 'server', 'oops'));
    await begin();
    await talk();
    expect(spoken[1]).toContain('Dobara bolein');
    await jest.advanceTimersByTimeAsync(400);
    await talk();
    expect(spoken[2]).toContain('line theek nahi');
    expect(view().phase).toBe('waiting');
  });

  it('without the microphone the buttons still work', async () => {
    io.record.mockRejectedValueOnce(new ApiError(0, 'mic_denied', 'no'));
    await begin();
    expect(spoken[1]).toContain('microphone');
    expect(view()).toMatchObject({ phase: 'waiting', deaf: true });
  });
});

describe('the buttons on the call', () => {
  it('do it at once, say it and hang up', async () => {
    await begin();
    await call.press(async () => ({ say: same("Great, let's start."), url: 'deepwork://focus/b1' }));
    expect(io.cancel).toHaveBeenCalled();
    expect(io.ask).not.toHaveBeenCalled();
    expect(spoken[1]).toBe("Great, let's start.");
    await jest.advanceTimersByTimeAsync(2000);
    expect(io.hangUp).toHaveBeenCalledTimes(1);
    expect(io.hangUp).toHaveBeenCalledWith('deepwork://focus/b1');
  });

  it('a button that needs an answer goes back to talking', async () => {
    await begin();
    await call.press(async () => ({ ask: same('Us waqt Gym hai. Kis waqt rakhoon?') }));
    await jest.advanceTimersByTimeAsync(400);
    expect(view()).toMatchObject({ phase: 'listening', said: 'Us waqt Gym hai. Kis waqt rakhoon?' });
    await talk('9 baje');
    expect(io.ask.mock.calls[0][0].history.map((h) => h.text)).toEqual(['Assalam-o-alaikum. Aap tayyar hain?', 'Us waqt Gym hai. Kis waqt rakhoon?']);
  });

  it('a button that fails goes back to talking too', async () => {
    await begin();
    await call.press(async () => {
      throw new Error('no');
    });
    await jest.advanceTimersByTimeAsync(400);
    expect(view().phase).toBe('listening');
  });

  it('an answer that arrives after a button is ignored', async () => {
    let answer: (t: CallTurn) => void = () => undefined;
    io.ask.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await begin();
    await talk();
    expect(view().phase).toBe('thinking');
    const pressed = call.press(async () => ({ say: same('Theek hai.') }));
    answer(turn({ reply: { text: 'Too late', voice: '-', language: 'ur-Latn' } }));
    await pressed;
    await flush();
    expect(spoken).not.toContain('Too late');
    expect(view().phase).toBe('ended');
  });

  it('hanging up ends it at once and only once', async () => {
    await begin();
    call.hangUp();
    call.hangUp();
    await flush();
    expect(view().phase).toBe('ended');
    expect(io.cancel).toHaveBeenCalled();
    expect(io.hush).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2000);
    expect(io.hangUp).toHaveBeenCalledTimes(1);
  });
});
