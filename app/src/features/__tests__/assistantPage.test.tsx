import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { AppState as AppStatus, BackHandler } from 'react-native';
import { createRoot, type Root } from 'test-renderer';
import { queryClient, STATE_KEY } from '@/lib/cache';
import { makeState } from '@/lib/__tests__/fixtures';
import type { AssistantAction, AssistantPlan, Transcript } from '@/lib/types';

// The conversation of the assistant's page, without its views: they only pass on what is said.

interface Listening { onText: (text: string) => void; typing: boolean; error: string | null; unsent: string }
interface Review {
  plan: AssistantPlan;
  left: ReadonlySet<string>;
  unsent: string;
  onLeave: (a: AssistantAction) => void;
  onApply: () => void;
  onDo: (a: AssistantAction) => void;
  onBack: () => void;
  onNext: (text: string) => void;
  onTalk: () => void;
}
interface Saved { plan: AssistantPlan; onNext: (text: string) => void }
interface SaveFirst { changes: AssistantAction[] | null; onSave: () => void; onDrop: () => void; onClose: () => void }
/** What is on the screen now, by the props the page gives it. */
const mockViews: { listening?: Listening; thinking?: { onCancel: () => void }; review?: Review; saved?: Saved; first?: SaveFirst } = {};
jest.mock('@/features/assistant', () => {
  const { useEffect } = require('react') as typeof import('react');
  const view = (name: keyof typeof mockViews) =>
    function View(props: never) {
      useEffect(() => {
        mockViews[name] = props;
        return () => void delete mockViews[name];
      }, [props]);
      return null;
    };
  return {
    cardKey: (a: { summary: string }) => a.summary,
    Listening: view('listening'),
    Thinking: view('thinking'),
    Review: view('review'),
    Saved: view('saved'),
    SaveFirst: view('first'),
  };
});
const mockCallMeNow = jest.fn((_date?: string) => undefined);
jest.mock('@/features/phone', () => ({ callMeNow: (date?: string) => mockCallMeNow(date) }));
jest.mock('@/features/day', () => ({ FocusNowSheet: () => null }));
jest.mock('@/ui', () => ({ DarkBars: () => null }));
const mockGoBack = jest.fn((): void => undefined);
jest.mock('@/lib/nav', () => ({ useGoBack: () => mockGoBack }));
jest.mock('../../../modules/deepwork-call', () => ({ phoneAvailable: true, ringHistory: () => [] }));
const mockPlan = jest.fn(async (_text: string, _meta: object): Promise<unknown> => null);
const mockApply = jest.fn(async (_run: string, _indexes: number[]): Promise<unknown> => null);
const mockStart = jest.fn(async (_input: object) => ({ id: 'b_new' }));
jest.mock('@/lib/api', () => ({
  api: {
    health: async () => ({ speech_to_text: { configured: true }, llm: {} }),
    plan: (text: string, meta: object) => mockPlan(text, meta),
    apply: (run: string, indexes: number[]) => mockApply(run, indexes),
    startFocus: (input: object) => mockStart(input),
  },
}));
/** They have said something, and paused. */
let mockSaid = (_words: string): void => undefined;
jest.mock('@/lib/voice', () => ({
  useVoice: ({ onAutoStop }: { onAutoStop: (t: Transcript, why: 'pause') => void }) => {
    mockSaid = (text) => onAutoStop({ text, language: 'en', confidence: 0.9 }, 'pause');
    return { phase: 'idle', level: 0, start: async () => undefined, stop: async () => null, cancel: async () => undefined };
  },
}));
// a voice that never says it has finished
const mockSpeak = jest.fn((_what: { text: string }): Promise<void> => new Promise(() => undefined));
jest.mock('@/lib/voiceReply', () => ({ speakReply: (what: { text: string }) => mockSpeak(what), stopReply: () => undefined }));
const mockBanner = jest.fn((_message: string) => undefined);
jest.mock('@/lib/banner', () => ({ showBanner: (message: string) => mockBanner(message) }));
const mockGo = jest.fn((_how: 'push' | 'replace', _href: unknown) => undefined);
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  router: { push: (href: unknown) => mockGo('push', href), replace: (href: unknown) => mockGo('replace', href) },
}));
jest.mock('expo-haptics', () => ({ notificationAsync: async () => undefined, NotificationFeedbackType: {} }));

const callNow = { index: 0, type: 'call_now', status: 'info', summary: 'Call you now', local_date: null } as unknown as AssistantAction;
const answer = (over: Partial<AssistantPlan> = {}) =>
  ({ run_id: 'run', transcript: 'Call me', reply_text: 'Calling you now.', reply_tts: 'Calling you now.', reply_language: 'en', actions: [callNow], ...over }) as unknown as AssistantPlan;

const change = (index: number, summary: string, over: Partial<AssistantAction> = {}) =>
  ({ index, type: 'add_commitment', status: 'ok', summary, when: 'Thu 29 Oct 19:00', ...over }) as unknown as AssistantAction;
const gym = change(0, 'Gym');
const milk = change(1, 'Buy milk', { type: 'add_reminder' });
const planned = (run_id: string, ...actions: AssistantAction[]) => answer({ run_id, reply_text: 'Gym on Thursday at 7.', reply_tts: 'Gym on Thursday at 7.', actions });

/** What the phone tells the app when it is left. */
let leave = (): void => undefined;
/** The phone's own back key. False: nobody on the page wanted it, so the page closes. */
let pressBack = (): boolean => false;
const type = async (text: string) => await act(async () => (mockViews.listening?.onText ?? mockViews.review?.onNext ?? mockViews.saved?.onNext)?.(text));

let page: Root | null = null;
async function openPage(): Promise<void> {
  const Assistant = (require('@/app/(app)/assistant') as typeof import('@/app/(app)/assistant')).default;
  queryClient.setQueryData(STATE_KEY, makeState());
  const root = createRoot();
  page = root;
  await act(async () => root.render(<QueryClientProvider client={queryClient}><Assistant /></QueryClientProvider>));
}

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGoBack.mockImplementation(() => undefined);
  mockSpeak.mockReturnValue(new Promise(() => undefined));
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined); // there is no server here
  const listeners: ((s: string) => void)[] = [];
  jest.spyOn(AppStatus, 'addEventListener').mockImplementation((_event, listener) => {
    listeners.push(listener as (s: string) => void);
    return { remove: () => void listeners.splice(listeners.indexOf(listener as (s: string) => void), 1) } as ReturnType<typeof AppStatus.addEventListener>;
  });
  leave = () => [...listeners].forEach((l) => l('background'));
  const backs: Parameters<typeof BackHandler.addEventListener>[1][] = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    backs.push(handler);
    return { remove: () => void backs.splice(backs.indexOf(handler), 1) } as ReturnType<typeof BackHandler.addEventListener>;
  });
  pressBack = () => [...backs].reverse().some((handler) => handler({} as never));
});

afterEach(async () => {
  await act(async () => page?.unmount());
  queryClient.clear(); // its timers would keep the tests from ending
});

describe('"Call me and tell me my schedule"', () => {
  it('calls at once, whatever the voice and the page do', async () => {
    mockPlan.mockResolvedValue(answer());
    mockGoBack.mockImplementation(() => {
      throw new Error('The imperative router is unavailable');
    });
    await openPage();
    await type('Call me and tell me my schedule');
    expect(mockCallMeNow.mock.calls).toEqual([[undefined]]);
  });

  it('calls about the day that was asked for', async () => {
    mockPlan.mockResolvedValue(answer({ actions: [{ ...callNow, local_date: '2026-10-29' }] }));
    await openPage();
    await type('Call me and tell me Thursday');
    expect(mockCallMeNow.mock.calls).toEqual([['2026-10-29']]);
  });

  it('calls also when the app is left before the answer is there', async () => {
    let arrive = (_plan: AssistantPlan): void => undefined;
    mockPlan.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await openPage();
    await type('Call me');
    await act(async () => leave());
    await act(async () => arrive(answer()));
    expect(mockCallMeNow).toHaveBeenCalledTimes(1);
  });

  it('closes the page behind the call, not before it', async () => {
    mockPlan.mockResolvedValue(answer());
    await openPage();
    await type('Call me');
    expect(mockGoBack).not.toHaveBeenCalled(); // "Calling you now" stays until the phone rings
    await act(async () => leave());
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    await act(async () => leave());
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });
});

describe('something more, while a plan is on the screen', () => {
  const ask = async (...plans: (AssistantPlan | Error)[]) => {
    for (const p of plans) {
      if (p instanceof Error) mockPlan.mockRejectedValueOnce(p);
      else mockPlan.mockResolvedValueOnce(p);
    }
    await openPage();
    await type('Gym on Thursday at 7');
  };

  it('goes on from that plan, without what was taken out by hand', async () => {
    await ask(planned('r1', gym, milk), planned('r2', gym), planned('r3', gym));
    expect(mockPlan.mock.calls).toEqual([['Gym on Thursday at 7', {}]]);
    await act(async () => mockViews.review?.onLeave(milk));
    await type('Make it 8');
    expect(mockPlan.mock.lastCall).toEqual(['Make it 8', { run_id: 'r1', left: [1] }]);
    await type('For two hours');
    expect(mockPlan.mock.lastCall).toEqual(['For two hours', { run_id: 'r2', left: [] }]);
  });

  it('starts anew after going back to the first screen', async () => {
    await ask(planned('r1', gym), planned('r2', milk));
    await act(async () => mockViews.review?.onBack());
    await act(async () => mockViews.first?.onDrop());
    await type('Remind me to buy milk');
    expect(mockPlan.mock.lastCall).toEqual(['Remind me to buy milk', {}]);
  });

  it('a spoken "no" takes everything out, on the screen too', async () => {
    mockSpeak.mockResolvedValue(undefined);
    mockPlan.mockResolvedValueOnce(planned('r1', gym)).mockResolvedValueOnce(planned('r2', gym));
    await openPage();
    // spoken: it listens again by itself, a moment after its reply
    const say = async (words: string) => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
      await act(async () => mockSaid(words));
    };
    await act(async () => mockViews.listening && (mockViews.listening as unknown as { onStart: () => void }).onStart());
    await say('Gym on Thursday at 7');
    await say('No');
    expect([...(mockViews.review?.left ?? [])]).toEqual(['Gym']);
    expect(mockApply).not.toHaveBeenCalled();
    await say('Make it 8 then');
    expect(mockPlan.mock.lastCall).toEqual(['Make it 8 then', { confidence: 0.9, language: 'en', run_id: 'r1', left: [0] }]);
  });

  it('keeps the plan when it is stopped, or the internet is gone, and what they wrote', async () => {
    await ask(planned('r1', gym), new Error('No internet.'));
    await type('Make it 8');
    expect(mockViews.review?.plan.run_id).toBe('r1');
    expect(mockViews.review?.unsent).toBe('Make it 8');
    expect(mockBanner).toHaveBeenCalledWith('No internet.');

    mockPlan.mockReturnValueOnce(new Promise(() => undefined));
    await type('Make it 9');
    expect(mockViews.review).toBeUndefined();
    await act(async () => mockViews.thinking?.onCancel());
    expect(mockViews.review?.plan.run_id).toBe('r1');
    // the back key does the same
    mockPlan.mockReturnValueOnce(new Promise(() => undefined));
    await type('Make it 9');
    await act(async () => expect(pressBack()).toBe(true));
    expect(mockViews.review?.plan.run_id).toBe('r1');
  });

  it('does not make them write a first request again when the internet is gone', async () => {
    await ask(new Error('No internet.'));
    expect(mockViews.listening).toMatchObject({ typing: true, error: 'No internet.', unsent: 'Gym on Thursday at 7' });
  });

  it('"call me now" rings at once and leaves the plan where it is', async () => {
    await ask(planned('r1', gym), answer({ run_id: 'r2' }), planned('r3', gym));
    await type('Call me now');
    expect(mockCallMeNow).toHaveBeenCalledTimes(1);
    await act(async () => leave()); // the call is on the screen
    expect(mockGoBack).not.toHaveBeenCalled();
    expect(mockViews.review?.plan.run_id).toBe('r1');
    await type('Make it 8');
    expect(mockPlan.mock.lastCall).toEqual(['Make it 8', { run_id: 'r1', left: [] }]);
  });

  it('"start now" opens the timer over the plan', async () => {
    const start = { index: 0, type: 'start_now', status: 'info', summary: 'Start now', session_id: 'b1' } as unknown as AssistantAction;
    mockSpeak.mockResolvedValue(undefined);
    await ask(planned('r1', gym), answer({ run_id: 'r2', actions: [start] }));
    await type('Start my session');
    expect(mockGo.mock.calls).toEqual([['push', { pathname: '/focus/[id]', params: { id: 'b1', start: '1' } }]]);
    expect(mockViews.review?.plan.run_id).toBe('r1');
  });
});

describe('leaving with something that is not saved yet', () => {
  const review = async (...actions: AssistantAction[]) => {
    mockPlan.mockResolvedValueOnce(planned('r1', ...actions));
    await openPage();
    await type('Gym on Thursday at 7');
  };
  const asked = () => mockViews.first?.changes?.map((a) => a.summary) ?? null;

  it('asks, and saves it', async () => {
    mockApply.mockResolvedValueOnce({ applied: [{ index: 0, type: 'add_commitment', id: 'c1' }], undo_until: new Date().toISOString() });
    await review(gym, change(1, 'Class', { status: 'clash' }));
    await act(async () => expect(pressBack()).toBe(true));
    expect(asked()).toEqual(['Gym']); // the clash can't be saved
    expect(mockGoBack).not.toHaveBeenCalled();
    await act(async () => mockViews.first?.onSave());
    expect(mockApply.mock.calls).toEqual([['r1', [0]]]);
    expect(mockViews.saved?.plan.run_id).toBe('r1');
    // it is saved now: nothing more to ask
    await act(async () => expect(pressBack()).toBe(false));
  });

  it('"Don’t save" leaves the way they were going', async () => {
    await review(gym);
    await act(async () => void pressBack());
    await act(async () => mockViews.first?.onDrop());
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockApply).not.toHaveBeenCalled();
  });

  it('stays when they close the question', async () => {
    await review(gym);
    await act(async () => mockViews.review?.onBack());
    expect(asked()).toEqual(['Gym']);
    await act(async () => mockViews.first?.onClose());
    expect(asked()).toBeNull();
    expect(mockViews.review?.plan.run_id).toBe('r1');
  });

  it('does not ask when nothing would be lost', async () => {
    await review(gym, milk);
    await act(async () => mockViews.review?.onLeave(gym));
    await act(async () => mockViews.review?.onLeave(milk));
    expect(pressBack()).toBe(false);
    await act(async () => mockViews.review?.onBack());
    expect(asked()).toBeNull();
    expect(mockViews.listening).toBeDefined();
  });

  it('"Call me now" on a card does not close the page behind the call', async () => {
    await review(gym, { ...callNow, index: 1 });
    await act(async () => mockViews.review?.onDo({ ...callNow, index: 1 }));
    expect(mockCallMeNow).toHaveBeenCalledTimes(1);
    await act(async () => leave());
    expect(mockGoBack).not.toHaveBeenCalled();
  });
});
