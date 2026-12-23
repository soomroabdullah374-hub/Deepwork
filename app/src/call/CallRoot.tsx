// The phone loads this under its ringing screen (CallActivity.kt), without the rest of the app:
// it gets ready while it rings and starts talking the moment you pick up.

import { QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { currentCall, onPhoneChange } from '../../modules/deepwork-call';
import { queryClient } from '../lib/cache';
import { start } from '../lib/start';
import { DarkTheme, fontFiles, palette } from '../lib/theme';
import { warmUpVoice } from '../lib/voiceReply';
import { CallScreen } from './CallScreen';

void start();

export default function CallRoot() {
  const [call, setCall] = useState(currentCall);
  const [fonts, fontError] = useFonts(fontFiles);
  useEffect(() => {
    warmUpVoice();
    // the same call must stay the same object, or the conversation would start over
    const update = () =>
      setCall((known) => {
        const next = currentCall();
        return known && next && known.phase === next.phase && known.alarm.id === next.alarm.id ? known : next;
      });
    update(); // it may have been answered while this was loading
    return onPhoneChange((what) => {
      if (what === 'call') update();
    });
  }, []);
  const answered = call?.phase === 'answered' ? call.alarm : null;
  return (
    <SafeAreaProvider style={{ backgroundColor: palette.dark.bg }}>
      <QueryClientProvider client={queryClient}>
        <DarkTheme>{answered && (fonts || fontError) ? <CallScreen key={answered.id} alarm={answered} /> : <View style={{ flex: 1 }} />}</DarkTheme>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
