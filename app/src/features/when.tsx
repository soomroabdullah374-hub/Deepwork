// When should it be? Free times of the next days, each with its reason, or any day and time
// picked by hand. The free times come from the server; picking by hand needs no internet.

import { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { clock, clockAt } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { useLoadedState } from '@/lib/queries';
import { fonts, radius, useTheme } from '@/lib/theme';
import { dayLabel, lengthLabel, localDate, localTime, localToUtc } from '@/lib/time';
import type { FreeSlot } from '@/lib/types';
import { Icon, Segmented, T } from '@/ui';
import { DateTile, TimeTile } from './pickers';

interface FreeTimes {
  data?: { slots: FreeSlot[] };
  error: unknown;
  isLoading: boolean;
}

/** What is picked. `target` is null while there is nothing to pick. */
export function useWhen(found: FreeTimes, first: { date: string; time: string }) {
  const tz = useLoadedState().profile.timezone;
  const [by, setBy] = useState<'free' | 'hand'>('free');
  const [chosen, setChosen] = useState<string | null>(null);
  const [date, setDate] = useState(first.date);
  const [time, setTime] = useState(first.time);
  const free = (found.data?.slots ?? []).filter((s) => !s.taken);
  // what was picked can be gone when the free times change with the length
  const pick = (free.find((s) => s.starts_at === chosen) ?? free[0])?.starts_at ?? null;
  const target = by === 'free' ? pick : localToUtc(`${date}T${time}`, tz).toISOString();
  return { by, setBy, pick, setChosen, date, setDate, time, setTime, target, label: target ? `${dayLabel(localDate(target, tz))}, ${clockAt(target, tz)}` : '' };
}

function Slot({ slot, on, onPress }: { slot: FreeSlot; on: boolean; onPress: () => void }) {
  const { c } = useTheme();
  const tz = useLoadedState().profile.timezone;
  const day = dayLabel(localDate(slot.starts_at, tz));
  const taken = Boolean(slot.taken);
  return (
    <Pressable
      disabled={taken}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: on, disabled: taken }}
      accessibilityLabel={`${day} ${clockAt(slot.starts_at, tz)}, ${slot.reason}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 60,
        paddingHorizontal: 14,
        borderRadius: radius.input,
        borderWidth: on ? 2 : 1,
        borderStyle: taken ? 'dashed' : 'solid',
        borderColor: on ? c.button : c.line,
        backgroundColor: taken ? c.surfaceSunk : c.surface,
      }}
    >
      {taken ? (
        <Icon name="ban" size={20} color={c.textSecondary} />
      ) : (
        <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? c.button : c.lineStrong, alignItems: 'center', justifyContent: 'center' }}>
          {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.button }} /> : null}
        </View>
      )}
      <View style={{ flex: 1 }}>
        <T variant="label" tone={taken ? 'secondary' : 'text'} style={{ textDecorationLine: taken ? 'line-through' : 'none', fontSize: 15 }}>
          {day}
        </T>
        <T variant="caption" tone="secondary">
          {slot.reason}
        </T>
      </View>
      <T variant="time" tone={taken ? 'secondary' : 'text'} style={{ fontFamily: fonts.monoMedium }}>
        {clockAt(slot.starts_at, tz)}
      </T>
    </Pressable>
  );
}

export function WhenPicker({
  when,
  found,
  minutes,
  earliest,
  latest,
  none,
  onChange,
}: {
  when: ReturnType<typeof useWhen>;
  found: FreeTimes;
  minutes: number;
  /** Days that can be picked by hand, as local dates. */
  earliest: string;
  latest: string;
  /** Said when there is no free time. */
  none: string;
  onChange: () => void;
}) {
  const { c } = useTheme();
  const tz = useLoadedState().profile.timezone;
  const change = <V,>(set: (value: V) => void) => (value: V) => {
    set(value);
    onChange();
  };
  const slots = found.data?.slots ?? [];
  const ends = new Date(localToUtc(`${when.date}T${when.time}`, tz).getTime() + minutes * 60_000);
  return (
    <>
      <Segmented
        value={when.by}
        onChange={change(when.setBy)}
        options={[
          { value: 'free', label: 'Free times' },
          { value: 'hand', label: 'Pick a time' },
        ]}
      />
      {when.by === 'hand' ? (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <DateTile label="Day" value={when.date} minimum={earliest} maximum={latest} onChange={change(when.setDate)} />
          <TimeTile label="Starts" title="When does it start?" value={when.time} note={`until ${clock(localTime(ends, tz))}`} onChange={change(when.setTime)} />
        </View>
      ) : found.isLoading ? (
        <ActivityIndicator color={c.mark} style={{ marginVertical: 24 }} />
      ) : found.error ? (
        <View style={{ gap: 4 }}>
          <T tone="danger">{errorMessage(found.error)}</T>
          <T tone="secondary">You can still pick a time by hand.</T>
        </View>
      ) : slots.length === 0 ? (
        <T tone="secondary">{`Nothing is free for ${lengthLabel(minutes)} ${none}`}</T>
      ) : (
        <View style={{ gap: 8 }}>
          {slots.map((s) => (
            <Slot key={s.starts_at} slot={s} on={s.starts_at === when.pick && !s.taken} onPress={() => change(when.setChosen)(s.starts_at)} />
          ))}
        </View>
      )}
    </>
  );
}
