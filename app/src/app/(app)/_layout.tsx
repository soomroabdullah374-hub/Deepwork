// The app proper. It opens on the plan saved on the phone and goes on with the server's as
// soon as that is there. Every link (a tapped reminder, the end of a call) leads to a screen
// below, with the tabs underneath so "back" always leads somewhere.

import { Redirect, router, Stack } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { onPhoneChange, phoneChecks } from '../../../modules/deepwork-call';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/http';
import { getFlag, phonePrefs, setFlag, setTheme } from '@/lib/prefs';
import { useAppState } from '@/lib/queries';
import { setupSteps } from '@/lib/setup';
import { push, replan, takePressed } from '@/lib/sync';
import { useTheme } from '@/lib/theme';
import { lookForUpdate } from '@/lib/update';
import { ErrorState, Loading } from '@/ui';

export const unstable_settings = { anchor: '(tabs)' };

/** Buttons pressed on a reminder while the app was away count the moment it is back. */
function usePressedButtons() {
  useEffect(() => {
    const take = () => {
      if (takePressed()) void push();
    };
    const back = AppState.addEventListener('change', (s) => {
      if (s === 'active') take();
    });
    const stop = onPhoneChange((what) => {
      if (what === 'queue') take();
    });
    return () => {
      back.remove();
      stop();
    };
  }, []);
}

/** A new version of the app is noticed when it starts and when it comes back, not at every glance. */
function useUpdates() {
  useEffect(() => {
    const look = () => void lookForUpdate().then((found) => found === 'new' && replan());
    look();
    const back = AppState.addEventListener('change', (s) => s === 'active' && look());
    return () => back.remove();
  }, []);
}

/** Once, before the first reminder is due: what this phone needs so that it really rings. */
function useSetupOnce(ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    (async () => {
      if (await getFlag('setup-shown')) return;
      const checks = phoneChecks();
      if (!checks || !setupSteps(checks, phonePrefs().ticked, { urduVoice: null }).some((s) => s.must && s.state !== 'ok')) return;
      await setFlag('setup-shown');
      router.push('/setup');
    })();
  }, [ready]);
}

export default function AppLayout() {
  const auth = useAuth();
  const { c } = useTheme();
  const { data, error, refetch } = useAppState(auth.status === 'signed_in');
  const theme = data?.profile.theme;

  usePressedButtons();
  useUpdates();
  useSetupOnce(Boolean(data));
  useEffect(() => {
    if (theme) setTheme(theme);
  }, [theme]);

  if (auth.status === 'signed_out') return <Redirect href="/" />;
  if (!data) {
    return error && auth.status === 'signed_in' ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : <Loading />;
  }

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg }, animation: 'slide_from_right' }}>
      <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
      <Stack.Screen name="new-goal" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="focus/[id]" options={{ presentation: 'fullScreenModal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="assistant" options={{ presentation: 'fullScreenModal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="move/[id]" options={{ presentation: 'transparentModal', animation: 'none', contentStyle: { backgroundColor: 'transparent' } }} />
      <Stack.Screen name="goal/session/[id]" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="commitment" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="reminder" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
    </Stack>
  );
}
