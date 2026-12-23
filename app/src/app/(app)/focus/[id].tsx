// [10] Focus session (always dark): the countdown, breaks, ten more minutes, finish or skip.
// ?start=1 starts the session first; a reminder's buttons open it with ?finish=1 or ?go=1.

import * as Haptics from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { Redirect, useLocalSearchParams, useNavigation } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';
import { FinishSheet, SkipSheet } from '@/features/session-sheets';
import { shownTitle } from '@/lib/agenda';
import { showBanner } from '@/lib/banner';
import { clockAt } from '@/lib/clock';
import { extension, focusedMs, leftMs, usePause } from '@/lib/focus';
import { errorMessage } from '@/lib/http';
import { currentMilestone, goalById, sessionNumber } from '@/lib/model';
import { usePulse } from '@/lib/motion';
import { useGoBack } from '@/lib/nav';
import { useLoadedState } from '@/lib/queries';
import { clashLine, clashOf, pauseSession, resumeSession, whyNot } from '@/lib/session';
import { act } from '@/lib/sync';
import { DarkTheme, fonts, palette } from '@/lib/theme';
import { lengthLabel } from '@/lib/time';
import type { Block } from '@/lib/types';
import { Button, Chip, DarkBars, Icon, IconButton, T } from '@/ui';

const d = palette.dark;
const MIN = 60_000;
const STARTABLE = new Set<Block['status']>(['planned', 'snoozed', 'missed']);

function fmt(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function Ring({ size, progress, still, children }: { size: number; progress: number; still: boolean; children: ReactNode }) {
  const breathe = usePulse(5000);
  const halo = useAnimatedStyle(() => ({ transform: [{ scale: still ? 1 : 1 + breathe.value * 0.04 }], opacity: still ? 0.35 : 0.35 + breathe.value * 0.25 }));
  const r = size / 2 - 16;
  const circ = 2 * Math.PI * r;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 14, borderColor: '#3A2A22' }, halo]} />
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke="#2A2927" strokeWidth={10} fill="none" />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={still ? d.textSecondary : d.mark}
          strokeWidth={10}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={`${circ * Math.max(0.002, Math.min(1, progress))} ${circ}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      {children}
    </View>
  );
}

function Running({ block, onOver }: { block: Block; onOver: (message: string) => void }) {
  const goBack = useGoBack();
  useKeepAwake();
  const { finish, go } = useLocalSearchParams<{ finish?: string; go?: string }>();
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const state = useLoadedState();
  const { profile } = state;
  const tz = profile.timezone;
  const goal = goalById(state, block.goal_id);
  const milestone = goal ? currentMilestone(goal) : null;
  const number = goal ? sessionNumber(goal, tz) : null;
  const pause = usePause(block.id);
  const [now, setNow] = useState(() => Date.now());
  const [sheet, setSheet] = useState<null | 'finish' | 'skip'>(null);
  /** The end for which the finish sheet has come up by itself. */
  const asked = useRef('');

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const started = block.status === 'in_progress';
  const paused = pause?.since ?? null;
  const left = started ? leftMs(block, now) : new Date(block.ends_at).getTime() - new Date(block.starts_at).getTime();
  const focused = started ? focusedMs(block, now) : 0;
  const total = focused + Math.max(0, left);
  const over = started && left <= 0;

  useEffect(() => {
    if (!over || asked.current === block.ends_at) return;
    asked.current = block.ends_at;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    setSheet((s) => s ?? 'finish');
  }, [block.ends_at, over]);

  const resume = useCallback(async () => {
    try {
      const next = await resumeSession(block);
      if (next) showBanner(`The end could not move all the way: ${clashLine(next, profile)}`, 'ink', 5000);
    } catch (err) {
      showBanner(errorMessage(err), 'danger');
    }
  }, [block, profile]);

  // from a button on a reminder; once, also when this screen was already open
  useEffect(() => {
    if (finish !== '1' && go !== '1') return;
    navigation.setParams({ finish: undefined, go: undefined });
    if (finish === '1') setSheet('finish');
    else void resume();
  }, [finish, go, navigation, resume]);

  const more = async () => {
    setSheet(null);
    try {
      await act(block.id, 'extend', { minutes: extension(block, 10) });
      showBanner('10 more minutes.');
    } catch (err) {
      const next = clashOf(err);
      const room = next ? Math.floor((new Date(next.starts_at).getTime() - Math.max(Date.now(), new Date(block.ends_at).getTime())) / MIN) : 0;
      showBanner(room > 0 ? `Only ${room} min free: ${whyNot(err, profile)}` : whyNot(err, profile), 'danger', 5000);
    }
  };
  const snooze = async () => {
    try {
      await act(block.id, 'snooze', { minutes: 10 });
      onOver('Moved 10 minutes. I remind you again.');
    } catch (err) {
      showBanner(whyNot(err, profile), 'danger', 5000);
    }
  };

  const size = Math.round(Math.min(300, width - 56, height * 0.38));
  const time = over ? `+${fmt(-left)}` : fmt(left);
  const digits = Math.round(size * (time.length > 6 ? 0.165 : 0.21));
  const chip = paused
    ? { icon: 'pause' as const, text: `On a break · ${lengthLabel((now - paused) / MIN)}` }
    : { icon: 'clock' as const, text: `${over ? 'Planned until' : 'Ends'} ${clockAt(started ? now + left : block.ends_at, tz)}` };

  return (
    <View style={{ flex: 1, backgroundColor: d.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12, paddingHorizontal: 20 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <IconButton icon="chevronDown" label="Close, the timer goes on" tone="dark" onPress={goBack} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: d.lineStrong, borderRadius: 999, paddingHorizontal: 12, minHeight: 32 }}>
          <Icon name={chip.icon} size={14} color={d.textSecondary} />
          <T variant="caption" color={d.textSecondary}>
            {chip.text}
          </T>
        </View>
      </View>

      <View style={{ alignItems: 'center', marginTop: 20, gap: 6 }}>
        <T variant="eyebrow" color={d.mark}>
          {number ? `Deep work · session ${number.n} of ${number.of}` : 'Deep work'}
        </T>
        <T variant="h2" color={d.text} align="center" numberOfLines={2} style={{ fontSize: 26, lineHeight: 32 }}>
          {shownTitle(block, profile)}
        </T>
      </View>

      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Ring size={size} progress={total ? focused / total : 0} still={paused !== null}>
          <T
            style={{ fontFamily: fonts.mono, fontSize: digits, lineHeight: digits * 1.15, letterSpacing: -2, color: over ? d.mark : d.text }}
            maxFontSizeMultiplier={1}
            accessibilityLabel={over ? `${fmt(-left)} over the planned time` : `${fmt(left)} left`}
          >
            {time}
          </T>
          <T variant="bodySm" color={d.textSecondary}>
            {paused ? 'Paused' : over ? 'over the planned time' : `left of ${lengthLabel(total / MIN)}`}
          </T>
          {milestone && !profile.hide_titles ? (
            <View style={{ marginTop: 10, maxWidth: size * 0.72 }}>
              <Chip label={milestone.title.length > 28 ? `${milestone.title.slice(0, 27)}…` : milestone.title} tone="sand" style={{ backgroundColor: '#2A2927', borderColor: '#2A2927' }} />
            </View>
          ) : null}
        </Ring>
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' }}>
        <View style={{ alignItems: 'center', gap: 8, width: 90 }}>
          <IconButton icon="plus" label="10 more minutes" tone="dark" size={56} onPress={more} />
          <T variant="caption" color={d.textSecondary}>
            10 min more
          </T>
        </View>
        <View style={{ alignItems: 'center', gap: 8, width: 90 }}>
          <IconButton
            icon={paused ? 'play' : 'pause'}
            label={paused ? 'Resume' : 'Pause'}
            tone="ivory"
            size={80}
            iconSize={28}
            onPress={() => (paused ? void resume() : pauseSession(block.id))}
          />
          <T variant="label" color={d.text}>
            {paused ? 'Resume' : 'Pause'}
          </T>
        </View>
        <View style={{ alignItems: 'center', gap: 8, width: 90 }}>
          <IconButton icon="check" label="Finish" tone="kiln" size={56} onPress={() => setSheet('finish')} />
          <T variant="caption" color={d.textSecondary}>
            Finish
          </T>
        </View>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 28, marginTop: 10 }}>
        <Button label="Start again in 10 min" variant="link" onPress={snooze} />
        <Button label="Skip it" variant="link" onPress={() => setSheet('skip')} />
      </View>

      <FinishSheet
        block={block}
        visible={sheet === 'finish'}
        title={over ? "Time's up. Nice work." : undefined}
        onClose={() => setSheet(null)}
        onDone={onOver}
        onMore={over ? more : undefined}
        onSkip={() => setSheet('skip')}
      />
      <SkipSheet block={block} visible={sheet === 'skip'} onClose={() => setSheet(null)} onDone={onOver} />
    </View>
  );
}

export default function Focus() {
  const goBack = useGoBack();
  const { id, start } = useLocalSearchParams<{ id: string; start?: string }>();
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>();
  const state = useLoadedState();
  const block = state.blocks.find((b) => b.id === id);
  // what was running stays on screen while it closes
  const [leaving, setLeaving] = useState<Block | null>(null);
  const wanted = start === '1';
  const starting = wanted && block?.kind === 'session' && STARTABLE.has(block.status) && !leaving;

  // once: left in place, "Start again in 10 min" would start it again right away
  useEffect(() => {
    if (!wanted) return;
    if (starting) act(id, 'start').catch((err) => showBanner(errorMessage(err), 'danger'));
    navigation.setParams({ start: undefined });
  }, [id, navigation, starting, wanted]);

  const shown = leaving ?? (block && (block.status === 'in_progress' || starting) ? block : null);
  if (!shown) return <Redirect href={{ pathname: '/item/[id]', params: { id } }} />;
  return (
    <DarkTheme>
      <DarkBars />
      <Running
        block={shown}
        onOver={(message) => {
          setLeaving(shown);
          showBanner(message);
          goBack();
        }}
      />
    </DarkTheme>
  );
}
