// [18] Move something: free times of the next 7 days, each with a one-line reason, or any day
// and time picked by hand. The usual time shows struck through when it's taken. The free
// times come from the server; a time picked by hand also works without internet.

import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { DateTile, TimeTile } from '@/features/pickers';
import { shownTitle } from '@/lib/agenda';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { clock, clockAt } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { goBack } from '@/lib/nav';
import { useLoadedState, useWeek } from '@/lib/queries';
import { whyNot } from '@/lib/session';
import { act } from '@/lib/sync';
import { fonts, radius, useTheme } from '@/lib/theme';
import { addDays, dayLabel, hhmm, lengthLabel, localDate, localTime, localToUtc, minutesBetween } from '@/lib/time';
import type { Block } from '@/lib/types';
import { Button, Icon, Segmented, Sheet, T } from '@/ui';

export default function Move() {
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
  const { c } = useTheme();
  const { profile } = useLoadedState();
  const tz = profile.timezone;
  const today = localDate(new Date(), tz);
  const day = localDate(block.starts_at, tz);
  const minutes = minutesBetween(block.starts_at, block.ends_at);
  const [by, setBy] = useState<'free' | 'hand'>('free');
  const found = useQuery({ queryKey: ['free-slots', block.id], queryFn: () => api.freeSlotsFor(block.id, 7) });
  const slots = found.data?.slots ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const pick = chosen ?? slots.find((s) => !s.taken)?.starts_at ?? null;
  const [date, setDate] = useState(day > today ? day : today);
  const [time, setTime] = useState(hhmm(localTime(block.starts_at, tz)));
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const target = by === 'free' ? pick : localToUtc(`${date}T${time}`, tz).toISOString();
  const label = target ? `${dayLabel(localDate(target, tz))}, ${clockAt(target, tz)}` : '';

  const move = async () => {
    if (!target) return;
    if (new Date(target).getTime() + minutes * 60_000 <= Date.now()) return setWhy('Pick a time that has not passed yet.');
    setBusy(true);
    try {
      await act(block.id, 'move', { starts_at: target });
      showBanner(`Moved to ${label}.`);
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
      <Segmented
        value={by}
        onChange={(v) => {
          setBy(v);
          setWhy(null);
        }}
        options={[
          { value: 'free', label: 'Free times' },
          { value: 'hand', label: 'Pick a time' },
        ]}
      />
      {by === 'hand' ? (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <DateTile label="Day" value={date} minimum={today} maximum={addDays(today, 60)} onChange={(d) => { setDate(d); setWhy(null); }} />
          <TimeTile label="Starts" title="When does it start?" value={time} note={`until ${clock(localTime(new Date(localToUtc(`${date}T${time}`, tz).getTime() + minutes * 60_000), tz))}`} onChange={(t) => { setTime(t); setWhy(null); }} />
        </View>
      ) : found.isLoading ? (
        <ActivityIndicator color={c.mark} style={{ marginVertical: 24 }} />
      ) : found.error ? (
        <View style={{ gap: 4 }}>
          <T tone="danger">{errorMessage(found.error)}</T>
          <T tone="secondary">You can still pick a time by hand.</T>
        </View>
      ) : slots.length === 0 ? (
        <T tone="secondary">{`Nothing is free for ${lengthLabel(minutes)} in the next 7 days. Pick a later day by hand.`}</T>
      ) : (
        <View style={{ gap: 8 }}>
          {slots.map((s) => {
            const date = localDate(s.starts_at, tz);
            const on = s.starts_at === pick && !s.taken;
            return (
              <Pressable
                key={s.starts_at}
                disabled={Boolean(s.taken)}
                onPress={() => {
                  setChosen(s.starts_at);
                  setWhy(null);
                }}
                accessibilityRole="radio"
                accessibilityState={{ checked: on, disabled: Boolean(s.taken) }}
                accessibilityLabel={`${dayLabel(date)} ${clockAt(s.starts_at, tz)}, ${s.reason}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  minHeight: 60,
                  paddingHorizontal: 14,
                  borderRadius: radius.input,
                  borderWidth: on ? 2 : 1,
                  borderStyle: s.taken ? 'dashed' : 'solid',
                  borderColor: on ? c.button : c.line,
                  backgroundColor: s.taken ? c.surfaceSunk : c.surface,
                }}
              >
                {s.taken ? (
                  <Icon name="ban" size={20} color={c.textSecondary} />
                ) : (
                  <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? c.button : c.lineStrong, alignItems: 'center', justifyContent: 'center' }}>
                    {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.button }} /> : null}
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  <T variant="label" tone={s.taken ? 'secondary' : 'text'} style={{ textDecorationLine: s.taken ? 'line-through' : 'none', fontSize: 15 }}>
                    {dayLabel(date)}
                  </T>
                  <T variant="caption" tone="secondary">
                    {s.reason}
                  </T>
                </View>
                <T variant="time" tone={s.taken ? 'secondary' : 'text'} style={{ fontFamily: fonts.monoMedium }}>
                  {clockAt(s.starts_at, tz)}
                </T>
              </Pressable>
            );
          })}
        </View>
      )}
      {why ? <T tone="danger">{why}</T> : null}
      <Button label={target ? `Move to ${label}` : 'Pick a free time'} disabled={!target} loading={busy} onPress={move} />
      <Button label="Not now" variant="link" style={{ alignSelf: 'center' }} onPress={goBack} />
    </>
  );
}
