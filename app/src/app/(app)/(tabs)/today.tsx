// [01] Today (light) · [02] Today (dark) · [03] Today first run.

import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { phoneAvailable } from '../../../../modules/deepwork-call';
import { BlockRow, FocusNowSheet, RingRow } from '@/features/day';
import { callMeNow, usePhoneSetup, useRingLog } from '@/features/phone';
import { agenda, dayToTell, shownTitle } from '@/lib/agenda';
import { showBanner } from '@/lib/banner';
import { clockAt, clockRange } from '@/lib/clock';
import {
  blocksOn,
  currentMilestone,
  goalById,
  goalProgress,
  greeting,
  missedSessions,
  nextSession,
  todaySummary,
  weekStats,
} from '@/lib/model';
import { usePulse, useRise } from '@/lib/motion';
import { useAppState, useLoadedState, useNow } from '@/lib/queries';
import { type Ring, ringsAhead } from '@/lib/rings';
import { whyNot } from '@/lib/session';
import { ringTrouble } from '@/lib/setup';
import { act } from '@/lib/sync';
import { fonts, screenPadding, useTheme } from '@/lib/theme';
import { dayLabel, lengthLabel, localDate, longDay, mondayOf, relativeIn, WEEKDAYS_LONG, weekdayOf } from '@/lib/time';
import type { AppState, Block } from '@/lib/types';
import { Avatar, BrandRow, Button, Card, DayRibbon, Icon, onInk, ProgressBar, RingFlag, Rows, SectionTitle, T, TAB_BAR_SPACE } from '@/ui';

function Rise({ i, children }: { i: number; children: React.ReactNode }) {
  return <Animated.View style={useRise(i)}>{children}</Animated.View>;
}

function PulseDot({ color }: { color: string }) {
  const p = usePulse(900);
  const style = useAnimatedStyle(() => ({ opacity: 1 - p.value * 0.6 }));
  return <Animated.View style={[{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }, style]} />;
}

function UpNext({ state, block, now }: { state: AppState; block: Block; now: Date }) {
  const tz = state.profile.timezone;
  const goal = goalById(state, block.goal_id);
  const milestone = goal ? currentMilestone(goal) : null;
  const running = new Date(block.starts_at) <= now;
  const open = (start: boolean) => router.push({ pathname: '/focus/[id]', params: start ? { id: block.id, start: '1' } : { id: block.id } });
  const snooze = () =>
    act(block.id, 'snooze', { minutes: 10 }).then(
      (b) => showBanner(`Now at ${clockAt((b ?? block).starts_at, tz)}. I remind you again.`),
      (e) => showBanner(whyNot(e, state.profile), 'danger', 5000),
    );
  const progress = goal ? goalProgress(goal) : 0;
  const size = 190;
  const r = 70;
  const circ = 2 * Math.PI * r;
  const label = block.status === 'in_progress' ? 'In progress' : running ? 'Up next · now' : `Up next · ${relativeIn(now, new Date(block.starts_at))}`;
  return (
    <Card tone="ink" padded={false} style={{ padding: 20, gap: 10 }} onPress={() => router.push({ pathname: '/item/[id]', params: { id: block.id } })} accessibilityLabel={`${label}: ${shownTitle(block, state.profile)}`}>
      <View style={{ position: 'absolute', right: -60, top: -64, width: size, height: size }} accessibilityElementsHidden>
        <Svg width={size} height={size}>
          <Circle cx={size / 2} cy={size / 2} r={r} stroke="#30302E" strokeWidth={30} fill="none" />
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            stroke="#D97757"
            strokeWidth={30}
            fill="none"
            strokeDasharray={`${circ * Math.max(0.12, progress)} ${circ}`}
            strokeLinecap="round"
            transform={`rotate(90 ${size / 2} ${size / 2})`}
          />
        </Svg>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <PulseDot color={onInk.accent} />
        <T variant="eyebrow" color={onInk.accent}>
          {label}
        </T>
      </View>
      <T variant="h2" color={onInk.text} style={{ fontSize: 26, lineHeight: 32, marginRight: 70 }} numberOfLines={3}>
        {state.profile.hide_titles ? shownTitle(block, state.profile) : (milestone?.title ?? block.title)}
      </T>
      <T variant="bodySm" color={onInk.secondary}>
        {state.profile.hide_titles ? '' : `${block.title} · `}
        <T variant="bodySm" color={onInk.secondary} style={{ fontFamily: fonts.mono }}>
          {clockRange(block.starts_at, block.ends_at, tz)}
        </T>
      </T>
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
        {block.status === 'in_progress' ? (
          <Button label="Continue" icon="play" style={{ flex: 1 }} onPress={() => open(false)} />
        ) : (
          <>
            <Button label="Start now" icon="play" style={{ flex: 1 }} onPress={() => open(true)} />
            <Button label="In 10 min" variant="dark" onPress={snooze} />
          </>
        )}
      </View>
    </Card>
  );
}

function MissedCard({ state, block }: { state: AppState; block: Block }) {
  const { c } = useTheme();
  const tz = state.profile.timezone;
  const day = localDate(block.starts_at, tz);
  const today = localDate(new Date(), tz);
  const when = day === today ? "Today's" : `${WEEKDAYS_LONG[weekdayOf(day)]}'s`;
  return (
    <Card onPress={() => router.push({ pathname: '/item/[id]', params: { id: block.id } })} accessibilityLabel={`${when} session was missed. Move it, or say you did it.`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="retry" size={20} color={c.mark} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="label" style={{ fontSize: 16 }}>{`${when} session was missed`}</T>
          <T variant="caption" tone="secondary">{`${shownTitle(block, state.profile)} · pick a free time, or say you did it`}</T>
        </View>
        <Icon name="chevronRight" size={20} color={c.textSecondary} />
      </View>
    </Card>
  );
}

function FirstRun() {
  const { c } = useTheme();
  const steps = ['Name it and set a deadline', 'Pick your days and time', 'Get a nudge before each session'];
  return (
    <View style={{ gap: 18, marginTop: 8 }}>
      <View style={{ alignItems: 'center' }}>
        <RingFlag size={170} />
      </View>
      <T variant="h1">Your first goal starts here.</T>
      <T tone="secondary">Give it a deadline and a weekly rhythm. DeepWork turns it into sessions and nudges you when it's time.</T>
      <View style={{ gap: 12 }}>
        {steps.map((s, i) => (
          <View key={s} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: i === 0 ? c.inverseSurface : c.sand, alignItems: 'center', justifyContent: 'center' }}>
              <T variant="caption" style={{ fontFamily: fonts.uiBold }} color={i === 0 ? (c.inverseSurface === '#141413' ? '#FAF9F5' : '#141413') : c.text}>
                {i + 1}
              </T>
            </View>
            <T>{s}</T>
          </View>
        ))}
      </View>
      <Button label="Create a goal" onPress={() => router.push('/new-goal')} />
      <Button label="Or just say it out loud" icon="mic" variant="link" onPress={() => router.push('/assistant')} />
    </View>
  );
}

function Conflicts({ state }: { state: AppState }) {
  const { c } = useTheme();
  const tz = state.profile.timezone;
  const first = state.conflicts.find((x) => x.kind === 'session');
  if (!first) return null;
  const n = state.conflicts.filter((x) => x.kind === 'session').length;
  return (
    <Card tone="danger" onPress={() => router.push(`/goal/${first.ref_id}`)} accessibilityLabel="Sessions that could not be placed">
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <Icon name="alert" size={20} color={c.danger} />
        <T variant="bodySm" style={{ flex: 1 }}>
          {`${n} session${n === 1 ? '' : 's'} couldn't be placed: ${dayLabel(localDate(first.starts_at, tz)).slice(0, 3)} ${clockAt(first.starts_at, tz)} clashes with ${first.clash_title ?? 'something'}. `}
          <T variant="bodySm" tone="button">
            Pick another time?
          </T>
        </T>
      </View>
    </Card>
  );
}

/** Shown until the phone lets every reminder and call through. */
function PhoneCard({ now }: { now: Date }) {
  const { c } = useTheme();
  const { missing } = usePhoneSetup();
  const trouble = ringTrouble(useRingLog(), now.getTime());
  if (!missing && !trouble) return null;
  const text = trouble
    ? trouble.kind === 'stopped'
      ? `Your phone held back ${trouble.times === 1 ? 'a reminder' : `${trouble.times} reminders`}`
      : `${trouble.times === 1 ? 'A reminder' : `${trouble.times} reminders`} could not be shown`
    : `${missing} step${missing === 1 ? '' : 's'} until your phone really rings`;
  return (
    <Card tone="danger" onPress={() => router.push('/setup')} accessibilityLabel={`${text}. Open phone setup`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Icon name="phone" size={22} color={c.danger} />
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="label" style={{ fontSize: 16 }}>
            {text}
          </T>
          <T variant="caption" tone="secondary">
            {trouble ? 'See why, and fix it in a minute.' : 'Phones stop apps to save battery. Tap to fix it.'}
          </T>
        </View>
        <Icon name="chevronRight" size={20} color={c.textSecondary} />
      </View>
    </Card>
  );
}

/** The day in order, with the times the phone reminds and calls. */
function DayList({ state, rings, now }: { state: AppState; rings: Ring[]; now: Date }) {
  const tz = state.profile.timezone;
  const { date, today } = dayToTell(state, now);
  const items = today ? blocksOn(state.blocks, date, tz).filter((b) => b.status !== 'cancelled') : agenda(state, date);
  const alone = rings.filter((r) => !r.block_id && localDate(r.at, tz) === date);
  const lines = [
    ...items.map((b) => ({ at: new Date(b.starts_at).getTime(), row: <BlockRow key={b.id} block={b} profile={state.profile} rings={rings.filter((r) => r.block_id === b.id)} onPress={() => router.push({ pathname: '/item/[id]', params: { id: b.id } })} /> })),
    ...alone.map((r) => ({ at: r.at, row: <RingRow key={r.id} ring={r} tz={tz} onPress={() => router.push('/reminders')} /> })),
  ].sort((a, b) => a.at - b.at);
  return (
    <>
      <SectionTitle right={<Button label="Week" variant="link" iconRight="chevronRight" onPress={() => router.push('/schedule')} />}>{today ? 'Today' : 'Tomorrow'}</SectionTitle>
      {lines.length ? (
        <Rows>{lines.map((l) => l.row)}</Rows>
      ) : (
        <Card onPress={() => router.push('/commitment')} accessibilityLabel="Nothing planned. Add a commitment">
          <T tone="secondary">{today ? 'Nothing is planned today. Tap to add something.' : 'Nothing is planned tomorrow. Tap to add something.'}</T>
        </Card>
      )}
    </>
  );
}

function WeekTarget({ state, now }: { state: AppState; now: Date }) {
  const { c } = useTheme();
  const monday = mondayOf(localDate(now, state.profile.timezone));
  const done = weekStats(state, state.blocks, monday, now).days.reduce((sum, d) => sum + d.doneMin, 0);
  const target = state.profile.weekly_target_min;
  if (!target && !done) return null;
  return (
    <Card onPress={() => router.navigate('/insights')} accessibilityLabel={`${lengthLabel(done)} of deep work this week${target ? ` of ${lengthLabel(target)}` : ''}`} style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
        <T variant="label" style={{ fontSize: 16 }}>
          {lengthLabel(done)}
        </T>
        <T variant="bodySm" tone="secondary">
          {target ? `of ${lengthLabel(target)} this week` : 'of deep work this week'}
        </T>
      </View>
      {target ? <ProgressBar progress={done / target} color={done >= target ? c.success : undefined} /> : null}
    </Card>
  );
}

export default function Today() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const state = useLoadedState();
  const query = useAppState();
  const now = useNow();
  const [refreshing, setRefreshing] = useState(false);
  const [starting, setStarting] = useState(false);
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const next = nextSession(state, now);
  const missed = missedSessions(state, now)[0];
  const rings = useMemo(() => ringsAhead(state, now), [state, now]);
  const firstRun = !state.goals.length && !state.commitments.length && !state.reminders.length;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingHorizontal: screenPadding, paddingBottom: TAB_BAR_SPACE + insets.bottom + 16, gap: 16 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={c.mark}
            colors={[c.mark]}
            onRefresh={async () => {
              setRefreshing(true);
              await query.refetch();
              setRefreshing(false);
            }}
          />
        }
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <BrandRow />
          <Avatar name={state.profile.display_name || 'You'} onPress={() => router.navigate('/settings')} />
        </View>
        {firstRun ? (
          <FirstRun />
        ) : (
          <>
            <Rise i={0}>
              <View style={{ gap: 6, marginTop: 4 }}>
                <T variant="eyebrow" tone="secondary">
                  {longDay(today)}
                </T>
                <T variant="display">{greeting(now, tz, state.profile.display_name)}</T>
                <T tone="secondary">{todaySummary(state, now)}</T>
              </View>
            </Rise>
            <PhoneCard now={now} />
            {next ? (
              <Rise i={1}>
                <UpNext state={state} block={next} now={now} />
              </Rise>
            ) : null}
            <Rise i={2}>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Button label="Deep work now" icon="play" variant={next ? 'secondary' : 'primary'} style={{ flex: 1 }} onPress={() => setStarting(true)} />
                {phoneAvailable ? <Button label="Call me" icon="phone" variant="secondary" onPress={callMeNow} /> : null}
              </View>
            </Rise>
            <Conflicts state={state} />
            {missed ? <MissedCard state={state} block={missed} /> : null}
            <Card>
              <DayRibbon blocks={state.blocks} now={now} tz={tz} onPressBlock={(b) => router.push({ pathname: '/item/[id]', params: { id: b.id } })} />
            </Card>
            <DayList state={state} rings={rings} now={now} />
            <WeekTarget state={state} now={now} />
          </>
        )}
      </ScrollView>
      <FocusNowSheet visible={starting} onClose={() => setStarting(false)} />
    </View>
  );
}
