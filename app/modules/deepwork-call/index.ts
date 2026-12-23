// The phone side of DeepWork (Android, see android/): it is given the plan (src/lib/plan.ts)
// and by itself shows every reminder and rings every call when it is due, with the app closed
// and without internet. It also remembers what happened, keeps the buttons that were pressed
// while the app was closed, and can say what on this phone stands in the way.
// Elsewhere (iOS, a browser) nothing here does anything.

import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import type { PhoneAlarm, PhonePlan } from '../../src/lib/plan';

/** What became of a reminder or call. */
export type RingWhat =
  | 'shown' | 'hidden' // a reminder; hidden: notifications are off
  | 'rang' | 'answered' | 'declined' | 'missed' | 'later' | 'ended' | 'failed' | 'busy'
  | 'together' // another call was on: it rings two minutes later
  | 'no_screen' // it rang on a dark or locked phone that did not let the call screen open
  | 'pressed' | 'opened' | 'not_needed' | 'synced'
  | 'late' | 'phone_off' | 'blocked'; // blocked: the phone did not let it go off in time

export interface RingEntry {
  id: string;
  kind: PhoneAlarm['kind'];
  mode: PhoneAlarm['mode'];
  title: string;
  /** When it was planned for, and when this happened (epoch ms). */
  due: number;
  when: number;
  what: RingWhat;
  note?: string;
}

/** A button pressed on a reminder while the app was closed. */
export interface PressedButton {
  id: string;
  type: 'snooze' | 'skip' | 'finish' | 'extend';
  block_id: string;
  at: number;
  minutes?: number;
}

type Channel = 'ok' | 'silent' | 'none';

export interface PhoneChecks {
  notifications: boolean;
  reminders_channel: Channel;
  calls_channel: Channel;
  exact_alarms: boolean;
  /** Not held back to save battery. */
  battery: boolean;
  /** "Restricted" in Android's own battery page for the app. */
  restricted: boolean;
  full_screen: boolean;
  microphone: boolean;
  /** May put its own new versions in place without asking; missing where Android always asks. */
  own_updates?: boolean;
  maker: 'vivo' | 'xiaomi' | 'oppo' | 'huawei' | 'samsung' | 'other';
  /** Vivo's own switches; missing when the phone does not tell. */
  popups?: boolean;
  lock_screen?: boolean;
  ringer: 'normal' | 'vibrate' | 'silent';
  ring_volume: number;
  media_volume: number;
  do_not_disturb: boolean;
  bucket?: string;
  /** When the phone was last switched on (epoch ms). */
  started_at: number;
  /** Alarms set with Android right now. */
  armed: number;
}

export type SettingPage =
  | 'notifications' | 'reminders_channel' | 'calls_channel' | 'exact_alarms' | 'battery' | 'full_screen' | 'sound' | 'do_not_disturb'
  | 'voice' | 'popups' | 'lock_screen' | 'autostart' | 'background_power' | 'own_updates' | 'app';

export interface CurrentCall {
  phase: 'ringing' | 'answered';
  alarm: PhoneAlarm;
}

/** A version of the app, as its release describes it. `code` counts up, `sha256` is the file's. */
export interface NewVersion {
  code: number;
  version: string;
  url: string;
  size: number;
  sha256: string;
  /** The oldest Android it runs on (API level). */
  min_sdk: number;
  news: string[];
}

type PhoneEvent = 'log' | 'queue' | 'call' | 'update';

interface NativePhone {
  setPlan(json: string): Promise<number>;
  goOffIn(seconds: number, alarm: string): void;
  finish(alarm: string): void;
  callNow(alarm: string): void;
  openedAt(): Promise<string | null>;
  currentCall(): string | null;
  callReady(): void;
  endCall(url: string | null): void;
  history(): string;
  queue(): string;
  dequeue(ids: string[]): void;
  checks(): string;
  openSetting(name: string): 'page' | 'app' | 'none';
  showFocus(session: string): void;
  hideFocus(): void;
  installed(): string;
  fetchUpdate(version: string): Promise<'ok' | 'offline' | 'space' | 'damaged'>;
  updateFetched(): number;
  askUpdate(version: string): boolean;
  updateWhenIdle(version: string): boolean;
  clear(): void;
  askNotifications(): Promise<{ granted: boolean; canAskAgain: boolean }>;
  pushToken(): Promise<string>;
  addListener(event: 'onChange', listener: (e: { what: PhoneEvent }) => void): { remove(): void };
}

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativePhone>('DeepworkCall') : null;

/** This phone can remind and ring by itself (Android). */
export const phoneAvailable = native !== null;

const read = <T>(json: string | null | undefined, otherwise: T): T => {
  try {
    return json ? (JSON.parse(json) as T) : otherwise;
  } catch {
    return otherwise;
  }
};

/** Replaces everything that is waiting. Returns how many alarms are set. */
export const setPlan = async (plan: PhonePlan): Promise<number> => (await native?.setPlan(JSON.stringify(plan))) ?? 0;

/** Goes off in `seconds`, exactly as something in the plan would (the tests in Settings). */
export const goOffIn = (seconds: number, alarm: PhoneAlarm): void => native?.goOffIn(seconds, JSON.stringify(alarm));

/** You are done with this one of your own reminders: nothing more comes about it. */
export const finishReminder = (alarm: PhoneAlarm): void => native?.finish(JSON.stringify(alarm));

/** Rings now. Does nothing while another call is on. */
export const callNow = (alarm: PhoneAlarm): void => native?.callNow(JSON.stringify(alarm));

/** The page this window of the app was opened for ("deepwork://item/…"), or null for the app itself. */
export const openedAt = async (): Promise<string | null> => (await native?.openedAt()) ?? null;

export const currentCall = (): CurrentCall | null => read<CurrentCall | null>(native?.currentCall(), null);

/** The conversation is on screen. */
export const callReady = (): void => native?.callReady();

/** Hangs up. With a url ("deepwork://focus/…") the app opens there, after unlocking. */
export const endCall = (url: string | null = null): void => native?.endCall(url);

/** What happened to the last 200 reminders and calls, oldest first. */
export const ringHistory = (): RingEntry[] => read<RingEntry[]>(native?.history(), []);

export const pressedButtons = (): PressedButton[] => read<PressedButton[]>(native?.queue(), []);
export const forgetPressed = (ids: string[]): void => native?.dequeue(ids);

/** What on this phone could keep it from ringing; null where there is nothing to check. */
export const phoneChecks = (): PhoneChecks | null => read<PhoneChecks | null>(native?.checks(), null);

/** Opens a page of the phone's settings. `app`: only DeepWork's own page could be opened. */
export const openSetting = (page: SettingPage): 'page' | 'app' | 'none' => native?.openSetting(page) ?? 'none';

/** The countdown in the notification shade while a session runs. */
export const showFocus = (session: { block_id: string; title: string; body: string; ends_at: number }): void =>
  native?.showFocus(JSON.stringify(session));
export const hideFocus = (): void => native?.hideFocus();

/** The version of the app on this phone, or null where it can't update itself. */
export const installedVersion = (): { code: number; version: string } | null => read(native?.installed(), null);

/** Has the file of a new version here, whole and checked ("ok"), or says what is in the way. */
export const fetchUpdate = async (version: NewVersion) => (await native?.fetchUpdate(JSON.stringify(version))) ?? 'offline';

/** How much of it is here so far (bytes); an "update" event says when that changed. */
export const updateFetched = (): number => native?.updateFetched() ?? 0;

/** Opens Android's page that asks whether to put it in place. False: that page did not open. */
export const askUpdate = (version: NewVersion): boolean => native?.askUpdate(JSON.stringify(version)) ?? false;

/** Has Android bring it by itself, on Wi-Fi while the phone lies still. False: this phone does not do that. */
export const updateWhenIdle = (version: NewVersion): boolean => native?.updateWhenIdle(JSON.stringify(version)) ?? false;

/** Nothing may ring or show any more (all data was deleted). */
export const clearPhone = (): void => native?.clear();

/** Asks to show notifications. Android stops asking after two refusals: then only its settings page helps. */
export async function askNotifications(): Promise<{ granted: boolean; canAskAgain: boolean }> {
  return native ? await native.askNotifications() : { granted: false, canAskAgain: false };
}

/** This phone's address for the server's backup alarms, or null (no Google services, no internet). */
export async function pushToken(): Promise<string | null> {
  try {
    return (await native?.pushToken()) ?? null;
  } catch {
    return null;
  }
}

export function onPhoneChange(listener: (what: PhoneEvent) => void): () => void {
  const subscription = native?.addListener('onChange', (e) => listener(e.what));
  return () => subscription?.remove();
}
