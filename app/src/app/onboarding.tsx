// [12] Onboarding: three swipeable slides on a Sand panel. "Get started" (or Skip)
// creates this phone's account; there is no sign-in screen.

import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { FlatList, Pressable, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { startAccount } from '@/lib/auth';
import { showBanner } from '@/lib/banner';
import { useFirstPage } from '@/lib/firstPage';
import { errorMessage } from '@/lib/http';
import { setFlag } from '@/lib/prefs';
import { fonts, useTheme } from '@/lib/theme';
import { BrandRow, Button, IconButton, RingFlag, RingsCard, T, WeekColumns } from '@/ui';

const SLIDES = [
  { key: '1', title: 'Put your week in.', body: 'Classes, work, the gym, a reminder to call home. Type it or just say it. You don’t need a goal.', art: 'week' },
  { key: '2', title: 'Your phone speaks up.', body: 'For each one it notifies you 30 minutes before, and calls you 15 minutes before to tell you what is next.', art: 'rings' },
  { key: '3', title: 'Room for deep work.', body: 'Working towards a goal? Give it a deadline, and DeepWork books the sessions around the rest of your week.', art: 'ring' },
] as const;

export default function Onboarding() {
  useFirstPage();
  const { c } = useTheme();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const list = useRef<FlatList>(null);

  const finish = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await setFlag('onboarded');
      await startAccount();
      router.replace('/today');
    } catch (err) {
      showBanner(errorMessage(err), 'danger');
      setBusy(false);
    }
  };
  const next = () => {
    if (index >= SLIDES.length - 1) return finish();
    // Programmatic scrolls don't report momentum end everywhere, so move the dots here.
    setIndex(index + 1);
    list.current?.scrollToIndex({ index: index + 1 });
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <FlatList
        ref={list}
        data={SLIDES}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        keyExtractor={(s) => s.key}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item, index: i }) => (
          <View style={{ width }}>
            <View
              style={{
                height: 440,
                backgroundColor: c.sand,
                borderBottomLeftRadius: 36,
                borderBottomRightRadius: 36,
                paddingTop: insets.top + 12,
                paddingHorizontal: 20,
              }}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 44 }}>
                <BrandRow />
                <Pressable onPress={finish} accessibilityRole="button" accessibilityLabel="Skip" hitSlop={10}>
                  <T variant="label">Skip</T>
                </Pressable>
              </View>
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                {item.art === 'ring' ? <RingFlag size={190} track={c.surface} /> : item.art === 'week' ? <WeekColumns /> : <RingsCard />}
              </View>
            </View>
            <View style={{ paddingHorizontal: 20, paddingTop: 28, gap: 12 }}>
              <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono }}>
                {`0${i + 1} / 03`}
              </T>
              <T variant="display">{item.title}</T>
              <T tone="secondary">{item.body}</T>
            </View>
          </View>
        )}
      />
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 24,
        }}
      >
        <View style={{ flexDirection: 'row', gap: 8 }} accessibilityLabel={`Slide ${index + 1} of 3`}>
          {SLIDES.map((s, i) => (
            <View key={s.key} style={{ width: i === index ? 28 : 8, height: 8, borderRadius: 4, backgroundColor: i === index ? c.mark : c.lineStrong }} />
          ))}
        </View>
        {index === SLIDES.length - 1 ? (
          <Button label="Get started" iconRight="arrowRight" loading={busy} onPress={finish} style={{ borderRadius: 999, paddingHorizontal: 24 }} />
        ) : (
          <IconButton icon="arrowRight" label="Next" tone="kiln" size={64} iconSize={24} onPress={next} />
        )}
      </View>
    </View>
  );
}
