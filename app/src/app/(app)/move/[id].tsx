// [18] Move something: to one of the free times of the next 7 days, or to any day and time
// picked by hand. The usual time shows struck through when it's taken.

import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useWhen, WhenPicker } from '@/features/when';
import { shownTitle } from '@/lib/agenda';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { clockAt } from '@/lib/clock';
import { useGoBack } from '@/lib/nav';
import { useLoadedState, useWeek } from '@/lib/queries';
import { whyNot } from '@/lib/session';
import { act } from '@/lib/sync';
import { useTheme } from '@/lib/theme';
import { addDays, dayLabel, hhmm, lengthLabel, localDate, localTime, minutesBetween } from '@/lib/time';
import type { Block } from '@/lib/types';
import { Button, Icon, Sheet, T } from '@/ui';

export default function Move() {
  const goBack = useGoBack();
  const { c } = useTheme();
  const { id, week } = useLocalSearchParams<{ id: string; week?: string }>();
  const state = useLoadedState();
  const saved = state.blocks.find((b) => b.id === id);
  // opened from a week that is not saved on the phone
  const other = useWeek(week ?? '', state.profile.timezone, !saved && Boolean(week));
  const block = saved ?? other.data?.find((b) => b.id === id);
  return (
    <Sheet visible onClose={goBack}>
      {block ? (
        <MoveForm block={block} />
      ) : other.isLoading ? (
        <ActivityIndicator color={c.mark} style={{ marginVertical: 24 }} />
      ) : (
        <>
          <T variant="h2">This is not on your schedule any more.</T>
          <Button label="Close" variant="secondary" onPress={goBack} />
        </>
      )}
    </Sheet>
  );
}

function MoveForm({ block }: { block: Block }) {
  const goBack = useGoBack();
  const { c } = useTheme();
  const { profile } = useLoadedState();
  const tz = profile.timezone;
  const today = localDate(new Date(), tz);
  const day = localDate(block.starts_at, tz);
  const minutes = minutesBetween(block.starts_at, block.ends_at);
  const found = useQuery({ queryKey: ['free-slots', block.id], queryFn: () => api.freeSlotsFor(block.id, 7) });
  const when = useWhen(found, { date: day > today ? day : today, time: hhmm(localTime(block.starts_at, tz)) });
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const move = async () => {
    if (!when.target) return;
    if (new Date(when.target).getTime() + minutes * 60_000 <= Date.now()) return setWhy('Pick a time that has not passed yet.');
    setBusy(true);
    try {
      await act(block.id, 'move', { starts_at: when.target });
      showBanner(`Moved to ${when.label}.`);
      goBack();
    } catch (err) {
      setBusy(false);
      setWhy(whyNot(err, profile));
    }
  };

  return (
    <>
      <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center' }}>
        <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: c.inverseSurface, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="retry" size={22} color={c.inverseSurface === '#141413' ? '#FAF9F5' : '#141413'} />
        </View>
        <View style={{ flex: 1 }}>
          <T variant="h2" numberOfLines={2}>{`Move ${shownTitle(block, profile)}`}</T>
          <T variant="caption" tone="secondary">{`${lengthLabel(minutes)} · was ${dayLabel(day)}, ${clockAt(block.starts_at, tz)}`}</T>
        </View>
      </View>
      <WhenPicker when={when} found={found} minutes={minutes} earliest={today} latest={addDays(today, 60)} none="in the next 7 days. Pick a later day by hand." onChange={() => setWhy(null)} />
      {why ? <T tone="danger">{why}</T> : null}
      <Button label={when.target ? `Move to ${when.label}` : 'Pick a free time'} disabled={!when.target} loading={busy} onPress={move} />
      <Button label="Not now" variant="link" style={{ alignSelf: 'center' }} onPress={goBack} />
    </>
  );
}
