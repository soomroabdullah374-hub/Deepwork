// [16] My schedule: the week, Monday to Sunday. Sessions only go in the gaps. Tap anything to
// see its details; the list underneath tells the picked day in words.

import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { shownTitle } from '@/lib/agenda';
import { clockRange } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { blocksOn, holdsTime, overlapCount } from '@/lib/model';
import { goBack } from '@/lib/nav';
import { useLoadedState, useNow, useWeek } from '@/lib/queries';
import { fonts, useTheme } from '@/lib/theme';
import { addDays, dayLabel, localDate, mondayOf, WEEKDAYS_SHORT, weekdayOf } from '@/lib/time';
import type { Block } from '@/lib/types';
import { Button, Card, Chip, Icon, IconButton, Screen, T, WeekGrid } from '@/ui';

const STATUS: Partial<Record<Block['status'], string>> = { done: 'Done', missed: 'Missed', skipped: 'Skipped', in_progress: 'Running' };

export default function Schedule() {
  const { c, scheme } = useTheme();
  const { date } = useLocalSearchParams<{ date?: string }>();
  const state = useLoadedState();
  const now = useNow(60_000);
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const thisMonday = mondayOf(today);
  const [picked, setPicked] = useState(date ?? today);
  const monday = mondayOf(picked);
  const inState = monday >= addDays(thisMonday, -7) && monday <= addDays(thisMonday, 7);
  const other = useWeek(monday, tz, !inState);
  const blocks = inState ? state.blocks : (other.data ?? []);
  const week = blocks.filter((b) => {
    const d = localDate(b.starts_at, tz);
    return d >= monday && d <= addDays(monday, 6);
  });
  const clashes = overlapCount(week) + (monday === thisMonday ? state.conflicts.length : 0);
  const items = blocksOn(week, picked, tz).filter((b) => b.status !== 'cancelled');
  const open = (b: Block) => router.push({ pathname: '/item/[id]', params: inState ? { id: b.id } : { id: b.id, week: monday } });
  const inkText = scheme === 'light' ? '#FAF9F5' : '#141413';

  return (
    <Screen
      footer={
        <Button
          label={picked > today ? `Add something on ${dayLabel(picked)}` : 'Add a commitment'}
          icon="plus"
          onPress={() => router.push(picked > today ? { pathname: '/commitment', params: { date: picked } } : '/commitment')}
        />
      }
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <IconButton icon="chevronLeft" label="Back" onPress={goBack} />
        {monday !== thisMonday ? (
          <Chip label="This week" onPress={() => setPicked(today)} />
        ) : (
          <Chip
            icon={clashes ? 'alert' : 'check'}
            tone="outline"
            label={clashes ? `${clashes} clash${clashes === 1 ? '' : 'es'}` : 'No overlaps this week'}
            style={clashes ? { borderColor: c.danger } : undefined}
          />
        )}
      </View>
      <View style={{ gap: 4 }}>
        <T variant="h1">My schedule</T>
        <T tone="secondary">Your week. Sessions only go in the gaps.</T>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <IconButton icon="chevronLeft" label="Previous week" tone="clear" size={32} iconSize={16} onPress={() => setPicked(addDays(monday, -7))} />
        <View style={{ flex: 1, flexDirection: 'row' }}>
          {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => {
            const isToday = d === today;
            const on = d === picked;
            return (
              <Pressable
                key={d}
                onPress={() => setPicked(d)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                accessibilityLabel={dayLabel(d)}
                hitSlop={{ top: 8, bottom: 8 }}
                style={{ flex: 1, alignItems: 'center', gap: 2 }}
              >
                <T variant="caption" tone={isToday ? 'mark' : 'secondary'} style={{ fontSize: 10, fontFamily: fonts.uiBold }}>
                  {WEEKDAYS_SHORT[weekdayOf(d)].toUpperCase()}
                </T>
                <View
                  style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.inverseSurface : 'transparent' }}
                >
                  <T variant="label" color={on ? inkText : isToday ? c.mark : c.text} style={{ fontSize: 13 }}>
                    {Number(d.slice(8))}
                  </T>
                </View>
              </Pressable>
            );
          })}
        </View>
        <IconButton icon="chevronRight" label="Next week" tone="clear" size={32} iconSize={16} onPress={() => setPicked(addDays(monday, 7))} />
      </View>
      {other.error && !inState ? <T tone="danger">{`This week isn't saved on your phone: ${errorMessage(other.error)}`}</T> : null}
      <WeekGrid blocks={week} monday={monday} today={today} tz={tz} onPressBlock={open} />
      <View style={{ flexDirection: 'row', gap: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: c.button }} />
          <T variant="caption" tone="secondary">
            Focus sessions
          </T>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: c.sand, borderWidth: 1, borderColor: c.lineStrong }} />
          <T variant="caption" tone="secondary">
            Your commitments
          </T>
        </View>
      </View>

      <T variant="h2">{picked === today ? 'Today' : dayLabel(picked)}</T>
      {items.length === 0 ? (
        <T tone="secondary">{other.isLoading && !inState ? 'Loading…' : 'Nothing on this day.'}</T>
      ) : (
        <Card padded={false}>
          {items.map((b, i) => (
            <Pressable
              key={b.id}
              onPress={() => open(b)}
              accessibilityRole="button"
              accessibilityLabel={`${b.title}, ${clockRange(b.starts_at, b.ends_at, tz)}`}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, borderTopWidth: i ? 1 : 0, borderColor: c.line, opacity: pressed ? 0.7 : holdsTime(b) ? 1 : 0.6 })}
            >
              <View style={{ width: 4, height: 28, borderRadius: 2, backgroundColor: b.kind === 'session' ? c.mark : c.lineStrong }} />
              <View style={{ flex: 1 }}>
                <T variant="label" numberOfLines={1} style={{ fontSize: 15 }}>
                  {shownTitle(b, state.profile)}
                </T>
                <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono }}>
                  {clockRange(b.starts_at, b.ends_at, tz)}
                </T>
              </View>
              {STATUS[b.status] ? (
                <T variant="caption" tone={b.status === 'missed' ? 'danger' : b.status === 'done' ? 'success' : 'secondary'}>
                  {STATUS[b.status]}
                </T>
              ) : null}
              <Icon name="chevronRight" size={16} color={c.textSecondary} />
            </Pressable>
          ))}
        </Card>
      )}
    </Screen>
  );
}
