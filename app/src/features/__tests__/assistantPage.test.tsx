import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { AppState as AppStatus } from 'react-native';
import { createRoot } from 'test-renderer';
import { queryClient, STATE_KEY } from '@/lib/cache';
import { makeState } from '@/lib/__tests__/fixtures';
import type { AssistantAction, AssistantPlan } from '@/lib/types';

// The conversation of the assistant's page, without its views: they only pass on what is said.

const mockViews: { typed?: (text: string) => void } = {};
jest.mock('@/features/assistant', () => ({
  cardKey: (a: { summary: string }) => a.summary,
  Listening: ({ onText }: { onText: (text: string) => void }) => {
    mockViews.typed = onText;
    return null;
  },
  Thinking: () => null,
  Review: () => null,
  Saved: () => null,
}));
const mockCallMeNow = jest.fn((_date?: string) => undefined);
jest.mock('@/features/phone', () => ({ callMeNow: (date?: string) => mockCallMeNow(date) }));
jest.mock('@/features/day', () => ({ FocusNowSheet: () => null }));
jest.mock('@/ui', () => ({ DarkBars: () => null }));
const mockGoBack = jest.fn((): void => undefined);
jest.mock('@/lib/nav', () => ({ useGoBack: () => mockGoBack }));
jest.mock('../../../modules/deepwork-call', () => ({ phoneAvailable: true, ringHistory: () => [] }));
const mockPlan = jest.fn(async (_text: string): Promise<unknown> => null);
jest.mock('@/lib/api', () => ({ api: { health: async () => ({ speech_to_text: { configured: true }, llm: {} }), plan: (text: string) => mockPlan(text) } }));
jest.mock('@/lib/voice', () => ({ useVoice: () => ({ phase: 'idle', level: 0, start: async () => undefined, stop: async () => null, cancel: async () => undefined }) }));
// a voice that never says it has finished
jest.mock('@/lib/voiceReply', () => ({ speakReply: () => new Promise(() => undefined), stopReply: () => undefined }));
jest.mock('expo-router', () => ({ useIsFocused: () => true, router: {} }));
jest.mock('expo-haptics', () => ({}));

const callNow = { index: 0, type: 'call_now', status: 'info', summary: 'Call you now', local_date: null } as unknown as AssistantAction;
const answer = (over: Partial<AssistantPlan> = {}) =>
  ({ run_id: 'run', transcript: 'Call me', reply_text: 'Calling you now.', reply_tts: 'Calling you now.', reply_language: 'en', actions: [callNow], ...over }) as unknown as AssistantPlan;

/** What the phone tells the app when it is left. */
let leave = (): void => undefined;

async function openPage(): Promise<void> {
  const Assistant = (require('@/app/(app)/assistant') as typeof import('@/app/(app)/assistant')).default;
  queryClient.setQueryData(STATE_KEY, makeState());
  await act(async () => createRoot().render(<QueryClientProvider client={queryClient}><Assistant /></QueryClientProvider>));
}

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGoBack.mockImplementation(() => undefined);
  const listeners: ((s: string) => void)[] = [];
  jest.spyOn(AppStatus, 'addEventListener').mockImplementation((_event, listener) => {
    listeners.push(listener as (s: string) => void);
    return { remove: () => void listeners.splice(listeners.indexOf(listener as (s: string) => void), 1) } as ReturnType<typeof AppStatus.addEventListener>;
  });
  leave = () => [...listeners].forEach((l) => l('background'));
});

describe('"Call me and tell me my schedule"', () => {
  it('calls at once, whatever the voice and the page do', async () => {
    mockPlan.mockResolvedValue(answer());
    mockGoBack.mockImplementation(() => {
      throw new Error('The imperative router is unavailable');
    });
    await openPage();
    await act(async () => mockViews.typed?.('Call me and tell me my schedule'));
    expect(mockCallMeNow.mock.calls).toEqual([[undefined]]);
  });

  it('calls about the day that was asked for', async () => {
    mockPlan.mockResolvedValue(answer({ actions: [{ ...callNow, local_date: '2026-10-29' }] }));
    await openPage();
    await act(async () => mockViews.typed?.('Call me and tell me Thursday'));
    expect(mockCallMeNow.mock.calls).toEqual([['2026-10-29']]);
  });

  it('calls also when the app is left before the answer is there', async () => {
    let arrive = (_plan: AssistantPlan): void => undefined;
    mockPlan.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await openPage();
    await act(async () => mockViews.typed?.('Call me'));
    await act(async () => leave());
    await act(async () => arrive(answer()));
    expect(mockCallMeNow).toHaveBeenCalledTimes(1);
  });

  it('closes the page behind the call, not before it', async () => {
    mockPlan.mockResolvedValue(answer());
    await openPage();
    await act(async () => mockViews.typed?.('Call me'));
    expect(mockGoBack).not.toHaveBeenCalled(); // "Calling you now" stays until the phone rings
    await act(async () => leave());
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    await act(async () => leave());
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });
});
