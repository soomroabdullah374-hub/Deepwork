// [11] Launch: where a start from the launcher goes. What is seen meanwhile is the starting
// animation, which the root layout lays over everything (`features/launch.tsx`).
// The plan saved on the phone opens at once. Without one it waits until this phone's
// account is checked.

import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { startAccount, useAuth } from '@/lib/auth';
import { queryClient, STATE_KEY } from '@/lib/cache';
import { getFlag } from '@/lib/prefs';
import { palette } from '@/lib/theme';

export default function Launch() {
  const auth = useAuth();
  const routed = useRef(false);

  useEffect(() => {
    if (routed.current) return;
    const saved = auth.status === 'loading' && Boolean(queryClient.getQueryData(STATE_KEY));
    if (auth.status === 'loading' && !saved) return;
    routed.current = true;
    (async () => {
      if (saved || auth.status === 'signed_in') return router.replace('/today');
      if (!(await getFlag('onboarded'))) return router.replace('/onboarding');
      // Seen the intro before, but there is no account on this phone (everything was
      // deleted): start a fresh one. If that fails, the intro's button tries again.
      try {
        await startAccount();
        router.replace('/today');
      } catch {
        router.replace('/onboarding');
      }
    })();
  }, [auth.status]);

  return <View style={{ flex: 1, backgroundColor: palette.light.button }} />;
}
