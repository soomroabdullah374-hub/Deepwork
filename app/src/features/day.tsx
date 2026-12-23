// A day as a list: what is planned, when the phone rings for it, and a session right now.

import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { type DayReminder, remindersOn, roomNow, shownTitle } from '@/lib/agenda';
import { api } from '@/lib/api';
import { clockAt, clockRange } from '@/lib/clock';
import { parseDuration } from '@/lib/duration';
import { holdsTime } from '@/lib/model';
import { queryClient, STATE_KEY, useLoadedState, useNow } from '@/lib/queries';
import type { Ring } from '@/lib/rings';
import { whyNot } from '@/lib/session';
import { fonts, useTheme } from '@/lib/theme';
import { lengthLabel, localDate } from '@/lib/time';
import type { Block, Profile } from '@/lib/types';
import { Button, Chip, Field, Icon, Rows, Sheet, T } from '@/ui';

const STATUS: Partial<Record<Block['status'], string>> = { done: 'Done', missed: 'Missed', skipped: 'Skipped', cancelled: 'Removed', in_progress: 'Running' };

/** The bell and the phone with their times: when the phone notifies and calls. */
function RingTimes({ rings: all, tz }: { rings: Ring[]; tz: string }) {
  const { c } = useTheme();
  const rings = all.filter((r) => !r.maybe);
  if (!rings.length) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 }}>
      {rings.map((r) => (
        <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Icon name={r.call ? 'phone' : 'bell'} size={12} color={r.call ? c.mark : c.textSecondary} />
          <T variant="caption" tone="secondary">
            {clockAt(r.at, tz)}
          </T>
        </View>
      ))}
    </View>
  );
}

/** One thing on the calendar; `rings`: when the phone reminds and calls for it. */
export function BlockRow({ block: b, profile, rings = [], onPress }: { block: Block; profile: Profile; rings?: Ring[]; onPress: () => void }) {
  const { c } = useTheme();
  const range = clockRange(b.starts_at, b.ends_at, profile.timezone);
  const title = shownTitle(b, profile);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${range}${STATUS[b.status] ? `, ${STATUS[b.status]}` : ''}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, opacity: pressed ? 0.7 : holdsTime(b) && b.status !== 'done' ? 1 : 0.6 })}
    >
      <View style={{ width: 4, alignSelf: 'stretch', marginVertical: 2, borderRadius: 2, backgroundColor: b.kind === 'session' ? c.mark : c.lineStrong }} />
      <View style={{ flex: 1, gap: 2 }}>
        <T variant="label" numberOfLines={1} style={{ fontSize: 15 }}>
          {title}
        </T>
        <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono }}>
          {range}
        </T>
        <RingTimes rings={rings} tz={profile.timezone} />
      </View>
      {STATUS[b.status] ? (
        <T variant="caption" tone={b.status === 'missed' ? 'danger' : b.status === 'done' ? 'success' : b.status === 'in_progress' ? 'mark' : 'secondary'}>
          {STATUS[b.status]}
        </T>
      ) : null}
      <Icon name="chevronRight" size={16} color={c.textSecondary} />
    </Pressable>
  );
}

/** One of your own reminders: its time, and when the phone notifies and calls for it. */
function ReminderRow({ reminder: { id, title, at }, rings, tz }: { reminder: DayReminder; rings: Ring[]; tz: string }) {
  const { c } = useTheme();
  const time = clockAt(at, tz);
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/reminder', params: { id } })}
      accessibilityRole="button"
      accessibilityLabel={`Reminder: ${title}, ${time}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{ width: 4, alignSelf: 'stretch', marginVertical: 2, borderRadius: 2, borderWidth: 1, borderColor: c.lineStrong }} />
      <View style={{ flex: 1, gap: 2 }}>
        <T variant="label" numberOfLines={1} style={{ fontSize: 15 }}>
          {title}
        </T>
        <T variant="caption" tone="secondary">
          <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono }}>
            {time}
          </T>
          {' · Reminder'}
        </T>
        <RingTimes rings={rings} tz={tz} />
      </View>
      <Icon name="chevronRight" size={16} color={c.textSecondary} />
    </Pressable>
  );
}

/** Where a reminder or call by itself is changed. */
export const openRing = (r: Ring) =>
  r.block_id ? router.push({ pathname: '/item/[id]', params: { id: r.block_id } })
  : r.reminder_id ? router.push({ pathname: '/reminder', params: { id: r.reminder_id } })
  : router.push('/reminders');

/**
 * A day in order: what is on the calendar, your own reminders still to come, and the calls and
 * notes about the day itself, each with the times the phone rings.
 */
export function DayLines({ items, rings, date, now, onOpen, empty }: {
  items: Block[];
  rings: Ring[];
  date: string;
  now: Date;
  onOpen?: (b: Block) => void;
  empty: React.ReactNode;
}) {
  const state = useLoadedState();
  const { profile } = state;
  const tz = profile.timezone;
  const open = onOpen ?? ((b: Block) => router.push({ pathname: '/item/[id]', params: { id: b.id } }));
  const own = remindersOn(state, date, now);
  const of = (x: DayReminder) => (r: Ring) => r.reminder_id === x.id && r.starts_at === x.at;
  const alone = rings.filter((r) => !r.block_id && !own.some((x) => of(x)(r)) && localDate(r.starts_at ?? r.at, tz) === date);
  const lines = [
    ...items.map((b) => ({ at: new Date(b.starts_at).getTime(), row: <BlockRow key={b.id} block={b} profile={profile} rings={rings.filter((r) => r.block_id === b.id)} onPress={() => open(b)} /> })),
    ...own.map((x) => ({ at: x.at, row: <ReminderRow key={`${x.id}@${x.at}`} reminder={x} rings={rings.filter(of(x))} tz={tz} /> })),
    ...alone.map((r) => ({ at: r.at, row: <RingRow key={r.id} ring={r} tz={tz} onPress={() => openRing(r)} /> })),
  ].sort((a, b) => a.at - b.at);
  return lines.length ? <Rows>{lines.map((l) => l.row)}</Rows> : empty;
}

/** A reminder or call by itself: the daily call, your own ones; `day` when it isn't clear. */
export function RingRow({ ring, tz, day, onPress }: { ring: Ring; tz: string; day?: string; onPress: () => void }) {
  const { c } = useTheme();
  const at = day ? `${day} ${clockAt(ring.at, tz)}` : clockAt(ring.at, tz);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${ring.label}, ${at}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 16, opacity: pressed ? 0.7 : 1 })}
    >
      <Icon name={ring.call ? 'phone' : 'bell'} size={16} color={ring.call ? c.mark : c.textSecondary} />
      <T variant="bodySm" numberOfLines={1} style={{ flex: 1 }}>
        {ring.label}
      </T>
      <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono }}>
        {at}
      </T>
    </Pressable>
  );
}

const LENGTHS = [25, 45, 60, 90, 120];

/** What they already asked for. */
export interface FocusPreset {
  goal_id?: string;
  title?: string;
  minutes?: number;
}

/** Deep work right now, for a goal or anything else, in the free time until the next thing. */
export function FocusNowSheet({ visible, onClose, ...rest }: { visible: boolean; onClose: () => void; preset?: FocusPreset; replace?: boolean }) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      {visible ? <FocusNow onClose={onClose} {...rest} /> : null}
    </Sheet>
  );
}

function FocusNow({ onClose, preset = {}, replace = false }: { onClose: () => void; preset?: FocusPreset; replace?: boolean }) {
  const { goals, blocks, profile } = useLoadedState();
  const now = useNow(10_000);
  const tz = profile.timezone;
  const go = replace ? router.replace : router.push;
  const active = goals.filter((g) => g.status === 'active');
  const [goal, setGoal] = useState<string | null>(preset.goal_id ?? (preset.title ? null : active[0]?.id ?? null));
  const [title, setTitle] = useState(preset.goal_id ? '' : (preset.title ?? ''));
  const [picked, setPicked] = useState<number | null>(preset.minutes ?? null);
  const [typed, setTyped] = useState('');
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { here, next, free } = roomNow({ blocks }, now);
  const lengths = LENGTHS.filter((m) => m <= free);
  if (!lengths.length && free >= 5) lengths.push(free);
  const asked = typed.trim() ? parseDuration(typed) : picked !== null && picked <= free ? picked : null;
  if (asked && !typed.trim() && !lengths.includes(asked)) lengths.push(asked);
  const minutes = asked ?? (lengths.includes(60) ? 60 : lengths.at(-1)) ?? null;
  const fits = minutes !== null && minutes >= 5 && minutes <= Math.min(free, 480);

  if (here) {
    const name = shownTitle(here, profile);
    return (
      <>
        <T variant="h2">{here.kind === 'session' ? `${name} is planned right now.` : `You have ${name} right now.`}</T>
        <T tone="secondary">{`It goes until ${clockAt(here.ends_at, tz)}. ${here.kind === 'session' ? 'Start that one, or move it first.' : 'Move or remove it if you want to use the time.'}`}</T>
        {here.kind === 'session' ? (
          <Button
            label={here.status === 'in_progress' ? 'Open the timer' : 'Start it'}
            icon="play"
            onPress={() => {
              onClose();
              go({ pathname: '/focus/[id]', params: { id: here.id, start: '1' } });
            }}
          />
        ) : null}
        <Button
          label="See its details"
          variant="secondary"
          onPress={() => {
            onClose();
            router.push({ pathname: '/item/[id]', params: { id: here.id } });
          }}
        />
      </>
    );
  }

  const start = async () => {
    if (!minutes) return;
    setBusy(true);
    setWhy(null);
    try {
      const block = await api.startFocus({ minutes, goal_id: goal ?? undefined, title: goal ? undefined : title.trim() || undefined });
      await queryClient.invalidateQueries({ queryKey: STATE_KEY });
      onClose();
      go({ pathname: '/focus/[id]', params: { id: block.id } });
    } catch (err) {
      setBusy(false);
      setWhy(whyNot(err, profile));
    }
  };

  return (
    <>
      <T variant="h2">Deep work now</T>
      <T tone="secondary">
        {next && free < 8 * 60 ? `You are free for ${lengthLabel(free)}, until ${shownTitle(next, profile)} at ${clockAt(next.starts_at, tz)}.` : 'Nothing is in your way. How long?'}
      </T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {lengths.map((m) => (
          <Chip
            key={m}
            label={lengthLabel(m)}
            tone="kiln"
            selected={!typed.trim() && m === minutes}
            onPress={() => {
              setTyped('');
              setPicked(m);
            }}
          />
        ))}
      </View>
      <Field
        label="Or type it"
        value={typed}
        onChangeText={setTyped}
        placeholder="50 min, 1h 20m, dedh ghanta…"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        hint={!typed.trim() ? undefined : fits ? `= ${lengthLabel(minutes)}` : `From 5 minutes to ${lengthLabel(Math.min(free, 480))}.`}
      />
      {active.length ? (
        <View style={{ gap: 8 }}>
          <T variant="label">For</T>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {active.map((g) => (
              <Chip key={g.id} label={g.title.length > 26 ? `${g.title.slice(0, 25)}…` : g.title} selected={goal === g.id} onPress={() => setGoal(g.id)} />
            ))}
            <Chip label="Something else" selected={goal === null} onPress={() => setGoal(null)} />
          </View>
        </View>
      ) : null}
      {goal === null ? <Field label="What · optional" value={title} onChangeText={(t) => setTitle(t.slice(0, 80))} placeholder="Tax papers, reading…" /> : null}
      {why ? <T tone="danger">{why}</T> : null}
      <Button label={fits ? `Start ${lengthLabel(minutes)}` : 'Start'} icon="play" disabled={!fits} loading={busy} onPress={start} />
    </>
  );
}
