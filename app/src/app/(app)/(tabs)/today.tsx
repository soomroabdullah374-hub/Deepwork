// [01] Today (light) · [02] Today (dark) · [03] Today first run.

import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { phoneAvailable } from '../../../../modules/deepwork-call';
import { DayLines, FocusNowSheet } from '@/features/day';
import { callMeNow, usePhoneSetup, useRingLog } from '@/features/phone';
import { agenda, dayToTell, shownTitle } from '@/lib/agenda';
import { showBanner } from '@/lib/banner';
import { clockAt, clockRange } from '@/lib/clock';
import { useFirstPage } from '@/lib/firstPage';
import {
  blocksOn,
  currentMilestone,
  goalById,
  goalProgress,
  greeting,
  missedSessions,
  type Next,
  nextUp,
  todaySummary,
  weekStats,
} from '@/lib/model';
import { usePulse, useRise } from '@/lib/motion';
import { useAppState, useLoadedState, useNow } from '@/lib/queries';
import { type Ring, ringsAhead, stillBefore } from '@/lib/rings';
import { whyNot } from '@/lib/session';
import { ringTrouble, troubleText } from '@/lib/setup';
import { act } from '@/lib/sync';
import { fonts, screenPadding, useTheme } from '@/lib/theme';
import { dayLabel, lengthLabel, localDate, longDay, mondayOf, relativeIn, WEEKDAYS_LONG, weekdayOf } from '@/lib/time';
import type { AppState, Block, Profile } from '@/lib/types';
import { useUpdate } from '@/lib/update';
import { Avatar, BrandRow, Button, Card, DayRibbon, Icon, onInk, ProgressBar, RingFlag, SectionTitle, T, TAB_BAR_SPACE, TopShade } from '@/ui';

function Rise({ i, children }: { i: number; children: React.ReactNode }) {
  return <Animated.View style={useRise(i)}>{children}</Animated.View>;
}

function PulseDot({ color }: { color: string }) {
  const p = usePulse(900);
  const style = useAnimatedStyle(() => ({ opacity: 1 - p.value * 0.6 }));
  return <Animated.View style={[{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }, style]} />;
}

/** What comes next, whatever it is, and when the phone notifies and calls for it. A session can be started here. */
function UpNext({ state, next: { at, block, reminder }, rings, now }: { state: AppState; next: Next; rings: Ring[]; now: Date }) {
  const { profile } = state;
  const tz = profile.timezone;
  const session = block?.kind === 'session' ? block : null;
  const goal = goalById(state, block?.goal_id);
  const milestone = goal && !profile.hide_titles ? currentMilestone(goal) : null;
  const title = block ? shownTitle(block, profile) : (reminder?.title ?? '');
  const alerts = stillBefore(rings.filter((r) => (block ? r.block_id === block.id : r.reminder_id === reminder?.id && r.starts_at === at)), at, tz);
  const progress = goal ? goalProgress(goal, tz) : 0;
  const size = 190;
  const r = 70;
  const circ = 2 * Math.PI * r;
  const label = block?.status === 'in_progress' ? 'In progress' : `Up next · ${relativeIn(now, new Date(at), tz)}`;
  return (
    <Card
      tone="ink"
      padded={false}
      style={{ padding: 20, gap: 10 }}
      onPress={() => (block ? router.push({ pathname: '/item/[id]', params: { id: block.id } }) : router.push({ pathname: '/reminder', params: { id: reminder!.id } }))}
      accessibilityLabel={`${label}: ${title}${alerts ? `. ${alerts}` : ''}`}
    >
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
      <T variant="h2" color={onInk.text} style={{ fontSize: 26, lineHeight: 32, marginRight: 96 }} numberOfLines={3}>
        {milestone?.title ?? title}
      </T>
      {/* clear of the ring in the corner */}
      <View style={{ marginRight: 76, gap: 2 }}>
        {milestone ? (
          <T variant="bodySm" color={onInk.secondary} numberOfLines={1}>
            {title}
          </T>
        ) : null}
        <T variant="bodySm" color={onInk.secondary}>
          <T variant="bodySm" color={onInk.secondary} style={{ fontFamily: fonts.mono }}>
            {block ? clockRange(block.starts_at, block.ends_at, tz) : clockAt(at, tz)}
          </T>
          {reminder ? ' · Reminder' : ''}
        </T>
      </View>
      {alerts ? (
        <T variant="caption" color={onInk.secondary}>
          {alerts}
        </T>
      ) : null}
      {session ? <SessionButtons block={session} profile={profile} /> : null}
    </Card>
  );
}

function SessionButtons({ block, profile }: { block: Block; profile: Profile }) {
  const open = (start: boolean) => router.push({ pathname: '/focus/[id]', params: start ? { id: block.id, start: '1' } : { id: block.id } });
  const snooze = () =>
    act(block.id, 'snooze', { minutes: 10 }).then(
      (b) => showBanner(`Now at ${clockAt((b ?? block).starts_at, profile.timezone)}. I remind you again.`),
      (e) => showBanner(whyNot(e, profile), 'danger', 5000),
    );
  return (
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

/** The two things the phone rings for. */
function AddButtons({ first }: { first?: boolean }) {
  return (
    <View style={{ flexDirection: first ? 'column' : 'row', gap: 10 }}>
      <Button label={first ? 'Add to your schedule' : 'Schedule'} accessibilityLabel={first ? undefined : 'Add to schedule'} icon="plus" variant={first ? 'primary' : 'secondary'} style={first ? undefined : { flex: 1 }} onPress={() => router.push('/commitment')} />
      <Button label={first ? 'Set a reminder' : 'Reminder'} accessibilityLabel="Set a reminder" icon="bell" variant="secondary" style={first ? undefined : { flex: 1 }} onPress={() => router.push('/reminder')} />
    </View>
  );
}

/** Another way to begin than the big buttons. */
function OtherWay({ icon, title, text, onPress }: { icon: 'play' | 'target'; title: string; text: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Card onPress={onPress} accessibilityLabel={`${title} ${text}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Icon name={icon} size={22} color={c.mark} />
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="label">{title}</T>
          <T variant="caption" tone="secondary">{text}</T>
        </View>
        <Icon name="chevronRight" size={18} color={c.textSecondary} />
      </View>
    </Card>
  );
}

function FirstRun({ profile, onFocus }: { profile: Profile; onFocus: () => void }) {
  const { c } = useTheme();
  const { default_lead_min: lead, default_call_min: call } = profile;
  const steps = [
    { icon: 'bell' as const, text: `A notification ${lead ? `${lengthLabel(lead)} before` : 'when it starts'}` },
    ...(call && profile.call_for === 'all' ? [{ icon: 'phone' as const, text: `A phone call ${lengthLabel(call)} before, and you can talk to it` }] : []),
    { icon: 'alarm' as const, text: '“It’s time”, right when it starts' },
  ];
  return (
    <View style={{ gap: 18, marginTop: 8 }}>
      <View style={{ alignItems: 'center' }}>
        <RingFlag size={170} />
      </View>
      <T variant="h1">What is on your schedule?</T>
      <T tone="secondary">Add a class, the gym, work or a reminder. For each one your phone gives you:</T>
      <View style={{ gap: 12 }}>
        {steps.map((s) => (
          <View key={s.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={s.icon} size={18} color={c.mark} />
            </View>
            <T style={{ flex: 1 }}>{s.text}</T>
          </View>
        ))}
      </View>
      <AddButtons first />
      <Button label="Or just say it out loud" icon="mic" variant="link" onPress={() => router.push('/assistant')} />
      <OtherWay icon="play" title="Want to focus right now?" text="Start the timer. Your phone tells you when the time is up." onPress={onFocus} />
      <OtherWay icon="target" title="Working towards something bigger?" text="Create a goal with a deadline, and DeepWork books the sessions for you." onPress={() => router.push('/new-goal')} />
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
    ? troubleText(trouble).short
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

/** A newer DeepWork is there. */
function UpdateCard() {
  const { c } = useTheme();
  const { next, byItself } = useUpdate();
  if (!next) return null;
  const title = `DeepWork ${next.version} is ready`;
  return (
    <Card onPress={() => router.push('/update')} accessibilityLabel={`${title}. See what’s new and update`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Icon name="download" size={22} color={c.mark} />
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="label" style={{ fontSize: 16 }}>
            {title}
          </T>
          <T variant="caption" tone="secondary">
            {byItself ? 'It comes by itself on Wi-Fi, or tap to update now.' : 'See what’s new and update.'}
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
  return (
    <>
      <SectionTitle right={<Button label="Week" variant="link" iconRight="chevronRight" onPress={() => router.push('/schedule')} />}>{today ? 'Today' : 'Tomorrow'}</SectionTitle>
      <DayLines
        items={items}
        rings={rings}
        date={date}
        now={now}
        empty={<T tone="secondary">{today ? 'Nothing is planned today.' : 'Nothing is planned tomorrow.'}</T>}
      />
      <AddButtons />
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
  useFirstPage();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const state = useLoadedState();
  const query = useAppState();
  const now = useNow();
  const [refreshing, setRefreshing] = useState(false);
  const [starting, setStarting] = useState(false);
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const next = nextUp(state, now);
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
          <>
            <PhoneCard now={now} />
            <UpdateCard />
            <FirstRun profile={state.profile} onFocus={() => setStarting(true)} />
          </>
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
            <UpdateCard />
            {next ? (
              <Rise i={1}>
                <UpNext state={state} next={next} rings={rings} now={now} />
              </Rise>
            ) : null}
            <Rise i={2}>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Button label="Deep work now" icon="play" variant={next?.block?.kind === 'session' ? 'secondary' : 'primary'} style={{ flex: 1 }} onPress={() => setStarting(true)} />
                {phoneAvailable ? <Button label="Call me" icon="phone" variant="secondary" onPress={() => callMeNow()} /> : null}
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
      <TopShade />
      <FocusNowSheet visible={starting} onClose={() => setStarting(false)} />
    </View>
  );
}
