// The assistant's screens: listening (or typing), what it understood, and what was saved. The
// conversation that leads through them is in app/(app)/assistant.tsx.

import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, TextInput, View } from 'react-native';
import Animated, { FadeIn, useAnimatedProps, useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';
import { phoneAvailable } from '../../modules/deepwork-call';
import { DayLines, openRing, RingRow } from '@/features/day';
import { callMeNow, usePhoneSetup } from '@/features/phone';
import { dayLines } from '@/lib/agenda';
import { clockRange, clockText } from '@/lib/clock';
import { useDraw, usePulse, useRise } from '@/lib/motion';
import { useGoBack } from '@/lib/nav';
import { callsThen, cardsOf, changesOf, heading, isOpen, ringsFor, savedLink, savedTitle } from '@/lib/outcome';
import { useLoadedState, useNow } from '@/lib/queries';
import { ringsAhead } from '@/lib/rings';
import { fonts, palette, radius, screenPadding, useTheme } from '@/lib/theme';
import { addDays, dayLabel, localDate } from '@/lib/time';
import type { ActionType, ApplyResult, AssistantAction, AssistantPlan } from '@/lib/types';
import type { useVoice } from '@/lib/voice';
import { Button, Card, Chip, DeepWorkMark, Group, Icon, type IconName, IconButton, Sheet, T, TopBar, TopShade, UndoToast, VoiceBars as Bars } from '@/ui';

/** What the voice is doing on the Review and Saved screens. */
export type Turn = 'idle' | 'speaking' | 'listening' | 'thinking';
export type Voice = ReturnType<typeof useVoice>;

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedPath = Animated.createAnimatedComponent(Path);
const dk = palette.dark;
const INK = '#30302E';
const IVORY = '#FAF9F5';
const KILN = '#D97757';

/** "Today", "Tomorrow", "Yesterday", "Thu 24 Dec" */
const dayName = (date: string, today: string) =>
  date === today ? 'Today' : date === addDays(today, 1) ? 'Tomorrow' : date === addDays(today, -1) ? 'Yesterday' : dayLabel(date);

// ───────────────────────── listening
const EXAMPLES = {
  en: ['What’s on tomorrow?', 'Call me and tell me my schedule', 'Deep work for 45 minutes now', 'Remind me at 5 pm to call Ammi', 'Gym every Monday and Friday at 6 pm'],
  'ur-Latn': ['Kal ka kya plan hai?', 'Mujhe call karo aur mera schedule batao', 'Abhi 45 minute deep work shuru karo', 'Shaam 5 baje yaad dilana, ammi ko call karna hai', 'Har Peer aur Jumma shaam 6 baje gym'],
};

function PulseRing({ delay }: { delay: number }) {
  const p = usePulse(1800 + delay);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: 1 + p.value * 0.45 }], opacity: 0.35 * (1 - p.value) }));
  return <Animated.View style={[{ position: 'absolute', width: 88, height: 88, borderRadius: 44, backgroundColor: dk.mark }, style]} />;
}

function Blink() {
  const p = usePulse(700);
  const style = useAnimatedStyle(() => ({ opacity: 1 - p.value * 0.8 }));
  return <Animated.View style={[{ width: 8, height: 8, borderRadius: 4, backgroundColor: dk.mark }, style]} />;
}

export function Listening({
  voice,
  typing,
  onTyping,
  error,
  onStart,
  onStop,
  onText,
  unsent,
  credit,
}: {
  voice: Voice;
  typing: boolean;
  onTyping: (typing: boolean) => void;
  error: string | null;
  /** Start recording a request (also on arrival). */
  onStart: () => void;
  /** The stop button: send what was said now. */
  onStop: () => void;
  onText: (text: string) => void;
  /** Said or written before, but there was no answer: it is still in the field. */
  unsent: string;
  credit: string;
}) {
  const goBack = useGoBack();
  const insets = useSafeAreaInsets();
  const examples = EXAMPLES[useLoadedState().profile.language] ?? EXAMPLES.en;
  const [draft, setDraft] = useState(unsent);

  useEffect(() => {
    if (typing) return;
    onStart();
    return () => {
      voice.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typing]);

  const recording = voice.phase === 'recording';
  const press = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    if (recording) onStop();
    else if (voice.phase === 'idle') onStart();
  };
  const tries = examples.map((e) => <Chip key={e} label={e} tone="outline" onPress={() => onText(e)} style={{ minHeight: 40 }} />);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: dk.bg }} behavior="padding">
      <View style={{ flex: 1, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16, paddingHorizontal: screenPadding }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <IconButton icon="x" label="Close" tone="dark" onPress={goBack} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#1F1E1D', borderRadius: 999, paddingHorizontal: 14, minHeight: 34 }}>
            {recording ? <Blink /> : null}
            <T variant="label" color={dk.text}>
              {typing ? 'Type it' : voice.phase === 'transcribing' ? 'Writing it down' : recording ? 'Listening' : 'Voice'}
            </T>
          </View>
          <IconButton icon={typing ? 'mic' : 'keyboard'} label={typing ? 'Speak instead' : 'Type instead'} tone="dark" onPress={() => onTyping(!typing)} />
        </View>

        {typing ? (
          <View style={{ flex: 1, marginTop: 20, gap: 12 }}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="What changed in your week, or what do you want to know?"
              placeholderTextColor={dk.textMuted}
              multiline
              autoFocus
              style={{ color: dk.text, fontFamily: fonts.display, fontSize: 26, lineHeight: 34, flex: 1, minHeight: 72, textAlignVertical: 'top' }}
            />
            {draft.trim() ? null : (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                style={{ flexGrow: 0, marginHorizontal: -screenPadding }}
                contentContainerStyle={{ gap: 8, paddingHorizontal: screenPadding }}
              >
                {tries}
              </ScrollView>
            )}
            <Button label="Check my week" iconRight="arrowRight" disabled={!draft.trim()} onPress={() => onText(draft.trim())} />
          </View>
        ) : (
          <View style={{ flex: 1, justifyContent: 'space-between', marginTop: 28, gap: 16 }}>
            <View style={{ flexShrink: 1, gap: 16 }}>
              <T style={{ fontFamily: fonts.display, fontSize: 30, lineHeight: 40, color: dk.text }}>
                {voice.phase === 'transcribing' ? 'Writing it down…' : recording ? 'Go ahead, I’m listening' : 'Tell me what you need'}
                {recording ? <T style={{ color: dk.mark, fontFamily: fonts.display, fontSize: 30 }}>|</T> : null}
              </T>
              <T variant="bodySm" color={dk.textSecondary}>
                Plan, move or cancel something, ask for your day, or have me remind or call you. Nothing is saved until you say yes.
              </T>
              <ScrollView style={{ flexShrink: 1, flexGrow: 0 }} showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: 'flex-start' }}>
                <T variant="caption" color={dk.textMuted}>
                  For example
                </T>
                {tries.slice(0, 4)}
              </ScrollView>
            </View>
            <View style={{ alignItems: 'center', gap: 14 }}>
              <Bars level={voice.level} active={recording} />
              <View style={{ width: 120, height: 120, alignItems: 'center', justifyContent: 'center' }}>
                {recording ? (
                  <>
                    <PulseRing delay={0} />
                    <PulseRing delay={600} />
                  </>
                ) : null}
                <Pressable
                  onPress={press}
                  disabled={voice.phase === 'transcribing'}
                  accessibilityRole="button"
                  accessibilityLabel={recording ? 'Done, check it now' : 'Talk'}
                  style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: dk.mark, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Icon name={recording ? 'stop' : 'mic'} size={28} color={IVORY} />
                </Pressable>
              </View>
              <T variant="label" color={dk.text}>
                {recording ? 'I’ll check it when you pause' : voice.phase === 'transcribing' ? 'One moment…' : 'Tap to talk'}
              </T>
            </View>
          </View>
        )}
        {error ? (
          <T variant="bodySm" color={dk.danger} style={{ marginTop: 12 }} accessibilityLiveRegion="polite">
            {error}
          </T>
        ) : null}
        <T variant="caption" color={dk.textMuted} align="center" style={{ marginTop: 14 }}>
          {credit}
        </T>
      </View>
    </KeyboardAvoidingView>
  );
}

export function Thinking({ onCancel }: { onCancel: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: dk.bg }}>
      <View style={{ paddingTop: insets.top + 12, paddingHorizontal: screenPadding }}>
        <IconButton icon="x" label="Stop, don’t check it" tone="dark" onPress={onCancel} />
      </View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingBottom: insets.bottom + 56 }}>
        <DeepWorkMark size={64} color={dk.mark} animated />
        <T color={dk.text}>Checking your week…</T>
      </View>
    </View>
  );
}

// ───────────────────────── the voice, on Review and Saved
export interface VoiceControls {
  /** Voice mode: it listens again after speaking. */
  live: boolean;
  onSkip: () => void;
  onSendNow: () => void;
  onEnd: () => void;
}

function VoiceBar({ turn, level, live, onSkip, onSendNow, onEnd }: { turn: Turn; level: number } & VoiceControls) {
  if (turn === 'idle') return null;
  const label = turn === 'listening' ? 'Listening…' : turn === 'speaking' ? 'Speaking…' : 'Checking…';
  const hint = turn === 'listening' ? 'Pause when you’re done' : turn === 'speaking' && live ? 'Then I’ll listen' : null;
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, borderRadius: 999, backgroundColor: INK, paddingLeft: 20, paddingRight: 8 }}
    >
      {turn === 'listening' ? (
        <Bars level={level} active count={7} height={26} color={KILN} />
      ) : turn === 'speaking' ? (
        <Icon name="speaker" size={20} color={KILN} />
      ) : (
        <ActivityIndicator color={KILN} />
      )}
      <View style={{ flex: 1 }}>
        <T variant="label" color={IVORY}>
          {label}
        </T>
        {hint ? (
          <T variant="caption" color="#B0AEA5">
            {hint}
          </T>
        ) : null}
      </View>
      {turn === 'listening' ? <IconButton icon="check" label="Done, check it now" tone="kiln" size={44} onPress={onSendNow} /> : null}
      {turn === 'speaking' ? <IconButton icon="mic" label="Talk now" tone="kiln" size={44} onPress={onSkip} /> : null}
      <IconButton icon="x" label="Stop the voice conversation" tone="dark" size={44} onPress={onEnd} />
    </Animated.View>
  );
}

/** Goes on from what is on the screen: "make it 8", "and remind me to buy milk". */
function NextField({ placeholder, draft, onDraft, onSend, onTalk }: { placeholder: string; draft: string; onDraft: (text: string) => void; onSend: (text: string) => void; onTalk?: () => void }) {
  const { c } = useTheme();
  const text = draft.trim();
  return (
    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
      <TextInput
        value={draft}
        onChangeText={onDraft}
        placeholder={placeholder}
        placeholderTextColor={c.textMuted}
        onSubmitEditing={() => text && onSend(text)}
        style={{ flex: 1, minWidth: 0, minHeight: 52, borderRadius: radius.input, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, paddingHorizontal: 16, color: c.text, fontFamily: fonts.ui, fontSize: 15 }}
      />
      {text || onTalk ? <IconButton icon={text ? 'arrowRight' : 'mic'} label={text ? 'Send' : 'Talk'} tone="kiln" size={52} onPress={() => (text ? onSend(text) : onTalk?.())} /> : null}
    </View>
  );
}

// ───────────────────────── review
const ICONS: Record<ActionType, IconName> = {
  add_commitment: 'plus',
  add_session: 'plus',
  add_goal: 'target',
  move_session: 'arrowRight',
  cancel_session: 'x',
  delete_commitment: 'trash',
  update_rule: 'retry',
  add_reminder: 'bell',
  delete_reminder: 'trash',
  set_alerts: 'alarm',
  daily_call: 'phone',
  show_schedule: 'calendar',
  start_now: 'play',
  call_now: 'phone',
  clarify: 'question',
  none: 'check',
};
const iconOf = (a: AssistantAction): IconName => (callsThen(a) ? 'phone' : (ICONS[a.type] ?? 'check'));

/** The same change after an answer moved the others around. */
export const cardKey = (a: AssistantAction) => `${a.type}|${a.summary}|${a.when ?? ''}`;

function ActionCard({
  a,
  index,
  busy,
  left,
  onAnswer,
  onLeave,
  onDo,
}: {
  a: AssistantAction;
  index: number;
  busy: boolean;
  /** Taken out by hand: it is not saved with the others. */
  left: boolean;
  onAnswer: (index: number, answer: string) => void;
  onLeave?: () => void;
  onDo: (a: AssistantAction) => void;
}) {
  const { c } = useTheme();
  const rise = useRise(index + 1);
  const [other, setOther] = useState(false);
  const [text, setText] = useState('');
  const question = a.status === 'needs_answer';
  const clash = a.status === 'clash';
  const tile = question ? c.button : c.sand;
  const when = a.when && !question ? clockText(a.when) : null;
  // on a small phone the time stands beside a short title only
  const beside = when !== null && a.type !== 'move_session' && a.summary.length + when.length <= (onLeave ? 23 : 28);
  const note = a.note && !question ? clockText(a.note) : null;
  const send = () => text.trim() && onAnswer(a.index, text.trim());
  return (
    <Animated.View style={rise}>
      <View
        style={{
          borderRadius: radius.card,
          borderWidth: question || clash ? 1.5 : 1,
          borderColor: question ? c.button : clash ? c.danger : c.line,
          backgroundColor: c.surface,
          padding: 14,
          gap: 10,
          opacity: a.status === 'invalid' || left ? 0.6 : 1,
        }}
      >
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: tile, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={clash ? 'alert' : iconOf(a)} size={20} color={question ? '#FAF9F5' : clash ? c.danger : c.text} />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <T variant="label" style={{ fontSize: 16, flex: 1, textDecorationLine: left ? 'line-through' : 'none' }}>
                {question ? clockText(a.question ?? a.summary) : a.summary}
              </T>
              {beside ? (
                <T variant="caption" style={{ fontFamily: fonts.monoMedium, maxWidth: 150 }} align="right">
                  {when}
                </T>
              ) : null}
            </View>
            {when && !beside ? (
              <T variant="caption" style={{ fontFamily: fonts.monoMedium }}>
                {when}
              </T>
            ) : null}
            {left ? (
              <T variant="caption" tone="secondary">
                Left out. It won’t be saved.
              </T>
            ) : note && a.status === 'ok' ? (
              <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Icon name="check" size={14} color={c.success} />
                <T variant="caption" tone="secondary" style={{ flex: 1 }}>
                  {note}
                </T>
              </View>
            ) : note ? (
              <T variant="caption" tone={clash ? 'danger' : 'secondary'}>
                {note}
              </T>
            ) : null}
          </View>
          {onLeave ? <IconButton icon={left ? 'plus' : 'x'} label={left ? `Put back: ${a.summary}` : `Leave out: ${a.summary}`} tone="clear" size={32} iconSize={16} onPress={onLeave} /> : null}
        </View>
        {a.status === 'info' && (a.type === 'start_now' || a.type === 'call_now') ? (
          <Button label={a.type === 'call_now' ? 'Call me now' : 'Start now'} icon={iconOf(a)} compact loading={busy} onPress={() => onDo(a)} />
        ) : null}
        {question || clash ? (
          <View style={{ gap: 8 }}>
            {question ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {(a.options ?? []).map((o) => (
                  <Chip key={o} label={clockText(o)} mono={/^\d|^[A-Z][a-z]{2} \d/.test(o)} disabled={busy} onPress={() => onAnswer(a.index, o)} />
                ))}
                <Chip label="Other" tone="outline" disabled={busy} onPress={() => setOther(true)} />
              </View>
            ) : (
              <Button label="Pick another time" variant="link" style={{ alignSelf: 'flex-start' }} onPress={() => setOther(true)} />
            )}
            {other ? (
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  autoFocus
                  placeholder={clash ? 'When instead? e.g. Friday 6 pm' : 'Your answer'}
                  placeholderTextColor={c.textMuted}
                  onSubmitEditing={send}
                  style={{ flex: 1, minHeight: 44, borderRadius: 12, borderWidth: 1, borderColor: c.line, paddingHorizontal: 12, color: c.text, fontFamily: fonts.ui, fontSize: 15 }}
                />
                <IconButton icon="arrowRight" label="Send answer" tone="kiln" onPress={send} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </Animated.View>
  );
}

/** The day they asked for, or several: what is on it, when the phone rings, and what is free. */
function DaysCard({ a, index }: { a: AssistantAction; index: number }) {
  const state = useLoadedState();
  const now = useNow(60_000);
  const rise = useRise(index + 1);
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const from = a.local_date ?? today;
  const days = dayLines(state, from, a.until_date ?? from, now);
  const rings = useMemo(() => ringsAhead(state, now), [state, now]);
  const empty = days.filter((d) => !d.items.length && !d.reminders.length).map((d) => dayName(d.date, today));
  const one = days.length === 1;
  return (
    <Animated.View style={[rise, { gap: 14 }]}>
      {days.map(({ date, items, reminders, gaps }) =>
        one || items.length || reminders.length ? (
          <View key={date} style={{ gap: 8 }}>
            <T variant="label" style={{ fontSize: 16 }}>
              {dayName(date, today)}
            </T>
            <DayLines items={items} rings={rings} date={date} now={now} empty={<T tone="secondary">{date < today ? 'Nothing was planned.' : 'Nothing is planned.'}</T>} />
            {one && items.length && gaps.length ? (
              <T variant="caption" tone="secondary">
                {`Free: ${gaps.map((g) => clockRange(g.from, g.to, tz)).join(', ')}`}
              </T>
            ) : null}
          </View>
        ) : null,
      )}
      {!one && empty.length ? <T variant="caption" tone="secondary">{empty.length === days.length ? 'Nothing is planned on these days.' : `Nothing on ${empty.join(', ')}.`}</T> : null}
      {one && from >= today && phoneAvailable ? <Button label="Call me now" icon="phone" variant="secondary" onPress={() => callMeNow(from)} /> : null}
      <Button label="Open my week" iconRight="arrowRight" variant="link" style={{ alignSelf: 'flex-start' }} onPress={() => router.push({ pathname: '/schedule', params: { date: from } })} />
    </Animated.View>
  );
}

export function Review({
  plan,
  busy,
  turn,
  level,
  left,
  onLeave,
  onAnswer,
  onApply,
  onDo,
  onBack,
  unsent,
  onNext,
  onTalk,
  voiceBar,
}: {
  plan: AssistantPlan;
  busy: 'answer' | 'apply' | 'start' | null;
  turn: Turn;
  level: number;
  /** The keys of the changes taken out by hand. */
  left: ReadonlySet<string>;
  onLeave: (a: AssistantAction) => void;
  onAnswer: (index: number, answer: string) => void;
  onApply: () => void;
  onDo: (a: AssistantAction) => void;
  onBack: () => void;
  unsent: string;
  onNext: (text: string) => void;
  onTalk: () => void;
  voiceBar: VoiceControls;
}) {
  const goBack = useGoBack();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(unsent);
  const changes = changesOf(plan);
  const ready = changes.filter((a) => a.status === 'ok' && !left.has(cardKey(a))).length;
  const nothingToSave = !isOpen(plan);
  const label = busy === 'answer' ? 'Checking…'
    : ready === 0 ? (changes.some((a) => a.status !== 'ok') || !changes.length ? 'Nothing to apply yet' : 'Nothing to apply')
    : ready === changes.length && ready > 1 ? `Apply all ${ready} changes` : `Apply ${ready} change${ready === 1 ? '' : 's'}`;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior="padding">
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 12, paddingHorizontal: screenPadding, paddingBottom: 24, gap: 14 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <IconButton icon="chevronLeft" label="Back" onPress={onBack} />
          <T variant="label" align="center" style={{ flex: 1, fontSize: 16, marginRight: 44 }}>
            {nothingToSave ? 'Assistant' : 'Review changes'}
          </T>
        </View>
        <T style={{ fontFamily: fonts.displayItalic, fontSize: 19, lineHeight: 27, color: c.textSecondary }}>{`“${plan.transcript.split('\n')[0]}”`}</T>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <DeepWorkMark size={22} />
          <T variant="h2" style={{ flex: 1 }}>
            {heading(plan)}
          </T>
        </View>
        {plan.reply_text ? <T tone="secondary">{plan.reply_text}</T> : null}
        {cardsOf(plan).map((a, i) =>
          a.type === 'show_schedule' && a.status === 'info' ? (
            <DaysCard key={`days-${a.index}`} a={a} index={i} />
          ) : (
            <ActionCard
              key={`${a.index}-${a.summary}`}
              a={a}
              index={i}
              busy={busy !== null}
              left={left.has(cardKey(a))}
              onAnswer={onAnswer}
              onLeave={a.status === 'ok' && (changes.length > 1 || left.has(cardKey(a))) ? () => onLeave(a) : undefined}
              onDo={onDo}
            />
          ),
        )}
        {turn === 'idle' && busy === null ? <NextField placeholder={nothingToSave ? 'Ask or change something else' : 'Change it, or add something'} draft={draft} onDraft={setDraft} onSend={onNext} /> : null}
      </ScrollView>
      <TopShade />
      <View style={{ paddingHorizontal: screenPadding, paddingTop: 8, paddingBottom: insets.bottom + 12, gap: 8 }}>
        <VoiceBar turn={turn} level={level} {...voiceBar} />
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          {turn === 'idle' ? <IconButton icon="mic" label="Answer by voice" tone="kiln" size={52} onPress={onTalk} /> : null}
          {draft.trim() ? (
            // what they wrote may change the plan: it goes first
            <Button label="Check this first" iconRight="arrowRight" disabled={busy !== null} onPress={() => onNext(draft.trim())} style={{ flex: 1 }} />
          ) : nothingToSave ? (
            <Button label="Done" onPress={goBack} style={{ flex: 1 }} />
          ) : (
            <Button label={label} disabled={ready === 0 || busy !== null} loading={busy === 'apply'} onPress={onApply} style={{ flex: 1 }} />
          )}
        </View>
        {nothingToSave ? null : (
          <T variant="caption" tone="secondary" align="center">
            {turn !== 'idle' && voiceBar.live
              ? 'Say “yes” or tap Apply to save. Undo for 10 seconds after.'
              : 'Nothing is saved until you tap Apply. Undo for 10 seconds after.'}
          </T>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

/** Going back while something is not on their plan yet: without it, the phone would stay quiet. */
export function SaveFirst({ changes, onSave, onDrop, onClose }: { changes: AssistantAction[] | null; onSave: () => void; onDrop: () => void; onClose: () => void }) {
  const { c } = useTheme();
  const one = changes?.length === 1;
  return (
    <Sheet visible={changes !== null} onClose={onClose}>
      {changes ? (
        <>
          <T variant="h2">{one ? 'Save it before you go?' : 'Save them before you go?'}</T>
          <T tone="secondary">{one ? 'This is not on your plan yet.' : `These ${changes.length} are not on your plan yet.`}</T>
          <View style={{ gap: 8 }}>
            {changes.map((a) => (
              <View key={a.index} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                <Icon name={iconOf(a)} size={18} color={c.text} />
                <T variant="label" style={{ flex: 1 }}>
                  {a.when ? `${a.summary} · ${clockText(a.when)}` : a.summary}
                </T>
              </View>
            ))}
          </View>
          <Button label="Save" onPress={onSave} />
          <Button label="Don’t save" variant="secondary" onPress={onDrop} />
        </>
      ) : null}
    </Sheet>
  );
}

// ───────────────────────── saved
function DoneMark() {
  const { c } = useTheme();
  const p = useDraw(700);
  const tick = useDraw(360, 600);
  const circ = 2 * Math.PI * 24;
  const ring = useAnimatedProps(() => ({ strokeDashoffset: circ * (1 - p.value) }));
  const check = useAnimatedProps(() => ({ strokeDashoffset: 24 * (1 - tick.value) }));
  return (
    <Svg width={56} height={56} viewBox="0 0 56 56">
      <AnimatedCircle cx={28} cy={28} r={24} stroke={c.success} strokeWidth={4} fill="none" strokeDasharray={`${circ} ${circ}`} animatedProps={ring} transform="rotate(-90 28 28)" />
      <AnimatedPath d="M17 29l7 7 15-15" stroke={c.success} strokeWidth={4.5} strokeLinecap="round" strokeLinejoin="round" fill="none" strokeDasharray="24 24" animatedProps={check} />
    </Svg>
  );
}

function splitLabel(label: string): [string, string] {
  const m = /^(.*?)\s((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?: \d{1,2} [A-Z][a-z]{2})?(?: \d{2}:\d{2})?)$/.exec(label);
  return m ? [m[1], clockText(m[2])] : [clockText(label), ''];
}

/** Things that make the phone ring. */
const RINGS: ActionType[] = ['add_commitment', 'add_session', 'move_session', 'update_rule', 'add_goal', 'add_reminder', 'set_alerts', 'daily_call'];

/** When the phone rings for what was just saved, and what still keeps it from ringing. */
function WhenItRings({ applied, saved }: { applied: AssistantAction[]; saved: ApplyResult['applied'] }) {
  const { c } = useTheme();
  const state = useLoadedState();
  const now = useNow(60_000);
  const { missing } = usePhoneSetup();
  const tz = state.profile.timezone;
  const today = localDate(now, tz);
  const rings = useMemo(() => ringsFor(ringsAhead(state, now), state.blocks, applied, saved), [applied, now, saved, state]);
  if (!state.profile.notifications_enabled && applied.some((a) => RINGS.includes(a.type))) {
    return <T tone="danger">Notifications and calls are off in Settings, so your phone stays quiet.</T>;
  }
  if (!rings.length) return null;
  return (
    <>
      <Group title="Your phone rings">
        {rings.map((r) => (
          <RingRow key={r.id} ring={r} tz={tz} day={dayName(localDate(r.at, tz), today)} onPress={() => openRing(r)} />
        ))}
      </Group>
      {missing ? (
        <Card tone="danger" onPress={() => router.push('/setup')} accessibilityLabel="Your phone may keep this from ringing. Open phone setup">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Icon name="phone" size={20} color={c.danger} />
            <T variant="bodySm" style={{ flex: 1 }}>
              {`${missing} step${missing === 1 ? '' : 's'} until your phone really rings. `}
              <T variant="bodySm" tone="button">
                Fix it now
              </T>
            </T>
          </View>
        </Card>
      ) : null}
    </>
  );
}

export function Saved({
  plan,
  saved,
  undoUntil,
  undone,
  turn,
  level,
  onUndo,
  unsent,
  onNext,
  onTalk,
  voiceBar,
}: {
  plan: AssistantPlan;
  saved: ApplyResult['applied'];
  undoUntil: number;
  undone: boolean;
  turn: Turn;
  level: number;
  onUndo: () => void;
  unsent: string;
  onNext: (text: string) => void;
  onTalk: () => void;
  voiceBar: VoiceControls;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const tz = useLoadedState().profile.timezone;
  const [showUndo, setShowUndo] = useState(undoUntil > Date.now());
  const [draft, setDraft] = useState(unsent);
  const applied = useMemo(() => plan.actions.filter((a) => saved.some((x) => x.index === a.index)), [plan, saved]);
  const link = savedLink(applied, saved, (at) => localDate(at, tz));
  const left = Math.max(1000, undoUntil - Date.now() - 2000);
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior="padding">
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 12, paddingHorizontal: screenPadding, gap: 18, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <TopBar title="Assistant" />
        <Animated.View entering={FadeIn.duration(250)} style={{ gap: 16 }}>
          {undone ? <Icon name="retry" size={40} color={c.textSecondary} /> : <DoneMark />}
          <T variant="h1">{undone ? 'Undone. Everything is as it was.' : savedTitle(applied)}</T>
          <View style={{ borderRadius: radius.card, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, opacity: undone ? 0.5 : 1 }}>
            {applied.map((a, i) => {
              const [what, at] = splitLabel(a.done_label ?? a.summary);
              return (
                <View key={a.index} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderColor: c.line }}>
                  <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: a.type === 'add_commitment' ? c.lineStrong : c.mark }} />
                  <T variant="bodySm" style={{ flex: 1, textDecorationLine: undone ? 'line-through' : 'none' }}>
                    {what}
                  </T>
                  {at ? (
                    <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono }}>
                      {at}
                    </T>
                  ) : null}
                </View>
              );
            })}
          </View>
          {undone ? null : <WhenItRings applied={applied} saved={saved} />}
          {undone ? null : <Button label={link.label} iconRight="arrowRight" variant="link" style={{ alignSelf: 'flex-start' }} onPress={() => router.replace(link.href)} />}
        </Animated.View>
      </ScrollView>
      <TopShade />
      <View style={{ paddingHorizontal: screenPadding, paddingTop: 8, paddingBottom: insets.bottom + 12, gap: 10 }}>
        {showUndo && !undone ? (
          <UndoToast
            message={`${applied.length} change${applied.length === 1 ? '' : 's'} saved`}
            duration={left}
            onAction={() => {
              setShowUndo(false);
              onUndo();
            }}
            onDone={() => setShowUndo(false)}
          />
        ) : null}
        {turn !== 'idle' ? (
          <VoiceBar turn={turn} level={level} {...voiceBar} />
        ) : (
          <NextField placeholder="Type a change, or tap the mic" draft={draft} onDraft={setDraft} onSend={onNext} onTalk={onTalk} />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
