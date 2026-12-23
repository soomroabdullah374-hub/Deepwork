import { QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { Stack, usePathname } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Launch } from '@/features/launch';
import { useBanner } from '@/lib/banner';
import { useWindow } from '@/lib/nav';
import { useThemePreference } from '@/lib/prefs';
import { queryClient } from '@/lib/queries';
import { start } from '@/lib/start';
import { fontFiles, palette, ThemeProvider, useTheme } from '@/lib/theme';
import { Banner, Bars } from '@/ui';

SplashScreen.preventAutoHideAsync().catch(() => undefined);
// The starting animation goes on from the same picture: no long fade in between.
SplashScreen.setOptions({ duration: 100, fade: true });
// The saved plan and this phone's account, for every way in (launch, links, a tapped reminder).
start().catch(() => undefined);

function BannerHost() {
  const banner = useBanner();
  const insets = useSafeAreaInsets();
  if (!banner) return null;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 100 }}>
      <Animated.View key={banner.id} entering={FadeInDown.duration(220)} exiting={FadeOutDown.duration(180)}>
        <Banner message={banner.text} tone={banner.tone} />
      </Animated.View>
    </View>
  );
}

function Shell() {
  const { scheme, c } = useTheme();
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(c.bg).catch(() => undefined);
  }, [c.bg]);
  // Only a start from the launcher comes past "/": a tapped reminder opens its page at once.
  const starting = usePathname() === '/';
  const [covered, setCovered] = useState(starting);
  if (starting && !covered) setCovered(true);
  const uncover = useCallback(() => setCovered(false), []);
  // The phone's own splash screen goes once the app is drawn; the starting animation takes it
  // away itself, in the moment it begins to move.
  useEffect(() => {
    const t = setTimeout(() => SplashScreen.hide(), starting ? 1500 : 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bars on={scheme} />
      <View style={{ flex: 1 }} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg }, animation: 'slide_from_right' }}>
          <Stack.Screen name="index" options={{ animation: 'none' }} />
          <Stack.Screen name="onboarding" options={{ animation: covered ? 'none' : 'fade' }} />
          <Stack.Screen name="(app)" options={{ animation: covered ? 'none' : 'fade' }} />
        </Stack>
      </View>
      <BannerHost />
      {covered ? <Launch ready={!starting} onGone={uncover} /> : null}
    </View>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  const preference = useThemePreference();
  useWindow();
  if (!fontsLoaded && !fontError) return <View style={{ flex: 1, backgroundColor: palette.light.button }} />;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider preference={preference}>
            <Shell />
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
