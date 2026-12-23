// The state of this phone for the screens: what still keeps it from ringing, and what rang.

import { useCallback, useEffect, useState } from 'react';
import { AppState as AppStatus } from 'react-native';
import { callNow, goOffIn, onPhoneChange, phoneChecks, type RingEntry, ringHistory } from '../../modules/deepwork-call';
import { queryClient, STATE_KEY } from '@/lib/cache';
import { clock24 } from '@/lib/clock';
import { callForDay, type PhoneAlarm } from '@/lib/plan';
import { usePhonePrefs } from '@/lib/prefs';
import { useLoadedState } from '@/lib/queries';
import { setupSteps } from '@/lib/setup';
import type { AppState } from '@/lib/types';
import { hasUrduVoice } from '@/lib/voiceReply';

/** Read again every time the app comes back to the front, for example from the phone's settings. */
export function usePhoneSetup() {
  const urdu = useLoadedState().profile.language === 'ur-Latn';
  const { ticked } = usePhonePrefs();
  const [checks, setChecks] = useState(phoneChecks);
  const [voice, setVoice] = useState<boolean | null>(null);
  const look = useCallback(() => {
    setChecks(phoneChecks());
    if (urdu) void hasUrduVoice().then(setVoice);
  }, [urdu]);
  useEffect(() => {
    if (urdu) void hasUrduVoice().then(setVoice);
    const sub = AppStatus.addEventListener('change', (s) => s === 'active' && look());
    return () => sub.remove();
  }, [look, urdu]);
  const steps = checks ? setupSteps(checks, ticked, { urduVoice: urdu ? voice : null }) : [];
  return { checks, steps, missing: steps.filter((s) => s.must && s.state !== 'ok').length, look };
}

/** What happened to the last reminders and calls, as it happens. */
export function useRingLog(): RingEntry[] {
  const [log, setLog] = useState(ringHistory);
  useEffect(() => {
    const read = () => setLog(ringHistory());
    const off = onPhoneChange((what) => what === 'log' && read());
    const sub = AppStatus.addEventListener('change', (s) => s === 'active' && read());
    return () => {
      off();
      sub.remove();
    };
  }, []);
  return log;
}

const MIN = 60_000;

/** A reminder or a call some seconds from now, on the same way as a real one. */
export function testIn(seconds: number, mode: 'notify' | 'call', urdu: boolean): void {
  const at = Date.now() + seconds * 1000;
  const call = mode === 'call';
  const alarm: PhoneAlarm = {
    id: `test-${at}`,
    kind: 'test',
    mode,
    at,
    until: at + 10 * MIN,
    title: call ? 'Test call' : 'Test reminder',
    body: call
      ? urdu ? 'Aap ki calls aise aayengi.' : 'This is how your calls look.'
      : urdu ? 'Aap ke reminders aise aayenge.' : 'This is how your reminders look.',
    url: 'deepwork://setup',
    group: '', // not part of the plan: a new plan leaves it alone
    buttons: call ? [] : [{ id: 'ok', label: 'OK' }],
    strong: true,
    about: 'test',
  };
  goOffIn(seconds, alarm);
}

/** The phone rings now, and the call tells the day: this one, or `date`. */
export function callMeNow(date?: string): void {
  const state = queryClient.getQueryData<AppState>(STATE_KEY);
  if (state) callNow(callForDay(state, new Date(), clock24(), date));
}
