// The call after you picked up: DeepWork tells what is next (or your whole day), you answer by
// talking or with the buttons, and what you agree is saved while you talk. Shown over the lock
// screen by CallActivity.kt, so nothing here may need the rest of the app.

import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Pressable, AppState as RNAppState, ScrollView, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { callReady, endCall, finishReminder } from '../../modules/deepwork-call';
import { type DayToTell, dayOfCall, shownTitle } from '../lib/agenda';
import { api, clipBase64 } from '../lib/api';
import { getAuth } from '../lib/auth';
import { queryClient, STATE_KEY } from '../lib/cache';
import { clockAt, clockRange } from '../lib/clock';
import { ApiError } from '../lib/http';
import { usePulse } from '../lib/motion';
import type { PhoneAlarm } from '../lib/plan';
import { useAppState } from '../lib/queries';
import { NO_PLAN, opening, tellPlan } from '../lib/say';
import { start } from '../lib/start';
import { refresh } from '../lib/sync';
import { fonts, palette, screenPadding } from '../lib/theme';
import type { AppState } from '../lib/types';
import { useVoice } from '../lib/voice';
import { speakReply, stopReply } from '../lib/voiceReply';
import { DeepWorkMark, Icon, type IconName, T, VoiceBars } from '../ui';
import { type Choice, choicesFor } from './choices';
import { type Call, type CallView, startCall } from './engine';
import { WORDS } from './words';

const dk = palette.dark;
const IVORY = '#FAF9F5';
/** With the screen off or another app in front, the call ends after this. */
const AWAY_MS = 20_000;
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

/** Records one turn at a time; every way it can end settles the same promise. */
function useRecorder() {
  const waiting = useRef<{ resolve(clip: string | null | undefined): void; reject(e: unknown): void } | null>(null);
  const turn = useRef(0);
  const settle = (clip: string | null | undefined, error?: unknown) => {
    const w = waiting.current;
    waiting.current = null;
    if (error) w?.reject(error);
    else w?.resolve(clip);
  };
  const voice = useVoice<string>({
    endOnPause: true,
    pauseMs: 1200,
    send: async (uri) => uri,
    onAutoStop: (uri, _why, error) => settle(uri, error),
  });
  return {
    level: voice.level,
    record: async (): Promise<string | null | undefined> => {
      const mine = ++turn.current;
      await voice.start();
      if (mine !== turn.current) {
        void voice.cancel();
        return undefined;
      }
      return await new Promise((resolve, reject) => (waiting.current = { resolve, reject }));
    },
    send: () => void voice.stop().then((uri) => settle(uri), (err) => settle(null, err)),
    cancel: () => {
      turn.current++;
      void voice.cancel();
      settle(undefined);
    },
  };
}

function Ring({ delay, size }: { delay: number; size: number }) {
  const p = usePulse(1800 + delay);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: 1 + p.value * 0.5 }], opacity: 0.35 * (1 - p.value) }));
  return <Animated.View style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, backgroundColor: dk.mark }, style]} />;
}

function RoundButton({ icon, label, color, onPress, turned }: { icon: IconName; label: string; color: string; onPress: () => void; turned?: boolean }) {
  return (
    <View style={{ alignItems: 'center', gap: 6, minWidth: 96 }}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => ({ width: 64, height: 64, borderRadius: 32, backgroundColor: color, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}
      >
        <View style={turned ? { transform: [{ rotate: '135deg' }] } : undefined}>
          <Icon name={icon} size={26} color={IVORY} />
        </View>
      </Pressable>
      <T variant="caption" color={dk.textSecondary}>
        {label}
      </T>
    </View>
  );
}

function ChoiceButton({ choice, onPress, disabled }: { choice: Choice; onPress: () => void; disabled: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => ({
        flex: 1, minHeight: 52, borderRadius: 16, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center',
        backgroundColor: choice.main ? '#B8532F' : '#30302E', opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
      })}
    >
      <T variant="label" color={IVORY} align="center" numberOfLines={2}>
        {choice.label}
      </T>
    </Pressable>
  );
}

/** The day it reads out, so you can follow along. */
function DayList({ day: { items, reminders }, profile, now, here }: { day: DayToTell; profile: AppState['profile']; now: Date; here: string }) {
  const { timezone: tz } = profile;
  const lines = [
    ...items.map((b) => ({
      id: b.id, at: new Date(b.starts_at).getTime(), title: shownTitle(b, profile), color: b.kind === 'session' ? dk.mark : dk.lineStrong,
      when: `${new Date(b.starts_at) <= now ? `${here} · ` : ''}${clockRange(b.starts_at, b.ends_at, tz)}`,
    })),
    ...reminders.map((r) => ({ id: r.id, at: r.at, title: r.title, color: undefined, when: clockAt(r.at, tz) })),
  ].sort((a, b) => a.at - b.at);
  if (!lines.length) return null;
  return (
    <View style={{ alignSelf: 'stretch', borderRadius: 20, backgroundColor: '#1F1E1D', paddingHorizontal: 16, paddingVertical: 6 }}>
      {lines.map((l) => (
        <View key={l.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9 }}>
          <View style={{ width: 4, alignSelf: 'stretch', borderRadius: 2, backgroundColor: l.color, borderWidth: l.color ? 0 : 1, borderColor: dk.lineStrong }} />
          <View style={{ flex: 1 }}>
            <T variant="label" color={dk.text} numberOfLines={1}>
              {l.title}
            </T>
            <T variant="caption" color={dk.textSecondary} style={{ fontFamily: fonts.mono }}>
              {l.when}
            </T>
          </View>
        </View>
      ))}
    </View>
  );
}

export function CallScreen({ alarm }: { alarm: PhoneAlarm }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  // What the phone knows; the server's news lands in the same place.
  const { data: state = null } = useAppState(false);
  const language = state?.profile.language ?? 'en';
  const words = WORDS[language];
  const [view, setView] = useState<CallView | null>(null);
  const [seconds, setSeconds] = useState(0);
  const recorder = useRecorder();
  const latest = useRef(recorder);
  latest.current = recorder;
  const call = useRef<Call | null>(null);
  const online = useRef<boolean | null>(null);
  const [openedAt] = useState(() => new Date());

  const fetchPlan = useCallback(async () => {
    await start();
    if (getAuth().status !== 'signed_in') return;
    try {
      await refresh();
      online.current = true;
    } catch (err) {
      online.current = !(err instanceof ApiError && err.code === 'offline');
    }
  }, []);

  useEffect(() => {
    const plan = queryClient.getQueryData<AppState>(STATE_KEY) ?? null;
    const lang = plan?.profile.language ?? 'en';
    const about = alarm.about ?? 'day';
    void fetchPlan(); // also tells whether the server can be reached, while the opening is spoken
    call.current = startCall({
      language: lang,
      opening: opening(alarm, plan, new Date()),
      online: () => online.current,
      show: setView,
      io: {
        speak: (l) => speakReply({ text: l.text, tts: l.tts, language: l.language ?? lang }, { onPhone: true }).catch(() => undefined),
        hush: stopReply,
        record: () => latest.current.record(),
        send: () => latest.current.send(),
        cancel: () => latest.current.cancel(),
        ask: async ({ clip, history, pending }) =>
          await api.callTurn({
            about, block_id: alarm.block_id, reminder_id: alarm.reminder_id, title: about === 'note' ? alarm.title : undefined,
            history, pending, audio: await clipBase64(clip), mime: 'audio/mp4',
          }),
        plan: (date) => {
          // the newest copy: something may have changed since the call began
          const known = queryClient.getQueryData<AppState>(STATE_KEY) ?? plan;
          return known ? tellPlan(known, date, new Date()) : NO_PLAN[lang];
        },
        changed: () => {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
          void fetchPlan();
        },
        finished: () => finishReminder(alarm),
        hangUp: endCall,
      },
    });
    return () => call.current?.hangUp();
  }, [alarm, fetchPlan]);

  // Back hangs up, and so does leaving the call for a while.
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      call.current?.hangUp();
      return true;
    });
    let away: ReturnType<typeof setTimeout> | undefined;
    const app = RNAppState.addEventListener('change', (s) => {
      clearTimeout(away);
      if (s === 'background') away = setTimeout(() => call.current?.hangUp(), AWAY_MS);
    });
    return () => {
      clearTimeout(away);
      back.remove();
      app.remove();
    };
  }, []);

  const ended = view?.phase === 'ended';
  useEffect(() => {
    if (ended) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [ended]);

  const phase = view?.phase ?? 'speaking';
  const choices = useMemo(() => choicesFor(alarm, state), [alarm, state]);
  const block = alarm.about === 'block' ? state?.blocks.find((b) => b.id === alarm.block_id) : undefined;
  const hint = words.hints[alarm.about === 'block' ? (block?.kind ?? 'session') : (alarm.about ?? 'day')];
  const status = phase === 'listening' && view?.muted ? words.status.muted : words.status[phase];
  const small = alarm.about === 'day' || height < 700;
  const circle = small ? 88 : 120;

  return (
    <View
      onLayout={callReady}
      style={{ flex: 1, backgroundColor: dk.bg, paddingTop: insets.top + (small ? 14 : 28), paddingBottom: insets.bottom + 16, paddingHorizontal: screenPadding, gap: 14 }}
    >
      <View style={{ alignItems: 'center', gap: 6 }}>
        <T variant="eyebrow" color={dk.mark}>
          {words.call}
        </T>
        <T style={{ fontFamily: fonts.display, fontSize: small ? 24 : 28, lineHeight: small ? 30 : 34, color: dk.text, textAlign: 'center' }} numberOfLines={2}>
          {alarm.title}
        </T>
        <T variant="label" color={dk.textSecondary} accessibilityLiveRegion="polite">
          {`${status} · ${mmss(seconds)}`}
        </T>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: small ? 14 : 22, paddingVertical: 8 }} showsVerticalScrollIndicator={false}>
        <View style={{ width: circle * 1.5, height: circle * 1.5, alignItems: 'center', justifyContent: 'center' }}>
          {phase === 'speaking' ? (
            <>
              <Ring delay={0} size={circle} />
              <Ring delay={700} size={circle} />
            </>
          ) : null}
          <Pressable
            onPress={() => call.current?.tap()}
            disabled={phase === 'thinking' || phase === 'ended'}
            accessibilityRole="button"
            accessibilityLabel={words.circle}
            style={{ width: circle, height: circle, borderRadius: circle / 2, backgroundColor: '#1F1E1D', alignItems: 'center', justifyContent: 'center' }}
          >
            <DeepWorkMark size={circle * 0.46} color={dk.mark} animated={phase === 'thinking'} />
          </Pressable>
        </View>
        <VoiceBars level={recorder.level} active={phase === 'listening' && !view?.muted} count={11} height={28} />
        {alarm.about === 'day' && state ? <DayList day={dayOfCall(state, alarm.date, openedAt)} profile={state.profile} now={openedAt} here={words.now} /> : null}
        <T style={{ fontFamily: fonts.display, fontSize: small ? 18 : 21, lineHeight: small ? 26 : 29, color: dk.text, textAlign: 'center' }}>{view?.said}</T>
        {view?.heard ? (
          <T variant="bodySm" color={dk.textSecondary} align="center">
            {`${words.you}: “${view.heard}”`}
          </T>
        ) : phase === 'listening' && !view?.muted ? (
          <T variant="bodySm" color={dk.textSecondary} align="center">
            {hint}
          </T>
        ) : null}
      </ScrollView>

      {view?.saved.length ? (
        <T variant="caption" color={dk.textSecondary} align="center">
          {`${words.inPlan}: ${view.saved.map((s) => words.saved[s] ?? words.saved.change).join(' · ')}`}
        </T>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {choices.map((c) => (
          <ChoiceButton key={c.id} choice={c} disabled={ended} onPress={() => void call.current?.press(c.run)} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', opacity: ended ? 0.4 : 1 }}>
        <RoundButton icon={view?.muted ? 'micOff' : 'mic'} label={view?.muted ? words.unmute : words.mute} color="#30302E" onPress={() => call.current?.mute(!view?.muted)} />
        <RoundButton icon="phone" turned label={words.hangUp} color="#C4453C" onPress={() => call.current?.hangUp()} />
      </View>
    </View>
  );
}
