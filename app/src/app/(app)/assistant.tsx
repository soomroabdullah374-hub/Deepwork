// [20] Listening · [21] Review changes · [22] Saved with undo — as a live conversation.
// Speech → text (Whisper, AssemblyAI) → plan (LLM) → every action checked → you apply → 10 s undo.
// In voice mode the assistant speaks its reply and listens again on its own: you answer
// its questions, give another time for a clash, and say "yes" to save or "no" to leave
// it. What you say or type next goes on from the plan on the screen ("make it 8", "and also…").
// Ask for your day and it tells it; "start now" and "call me now" happen at once.
// Recording ends when you pause. Any tap takes over from the voice.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState as AppStatus, BackHandler } from 'react-native';
import { phoneAvailable } from '../../../modules/deepwork-call';
import { cardKey, Listening, Review, Saved, SaveFirst, Thinking, type Turn, type VoiceControls } from '@/features/assistant';
import { FocusNowSheet, type FocusPreset } from '@/features/day';
import { callMeNow } from '@/features/phone';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { doNow, joinLines, type Line, line, type Listen, nextTurn, type ReplyLanguage, saves, shortAnswer } from '@/lib/conversation';
import { ApiError, errorMessage } from '@/lib/http';
import { useGoBack } from '@/lib/nav';
import { isOpen, startNow } from '@/lib/outcome';
import { STATE_KEY, useLoadedState } from '@/lib/queries';
import { tellAsked } from '@/lib/say';
import { whyNot } from '@/lib/session';
import { DarkTheme } from '@/lib/theme';
import type { ApplyResult, AppState, AssistantAction, AssistantPlan, Transcript } from '@/lib/types';
import { type AutoStop, useVoice } from '@/lib/voice';
import { speakReply, stopReply } from '@/lib/voiceReply';
import { DarkBars } from '@/ui';

type Phase = 'listening' | 'review' | 'saved';

const replyLine = (p: AssistantPlan): Line => ({ text: p.reply_text, tts: p.reply_tts || p.reply_text });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default function Assistant() {
  const goBack = useGoBack();
  const state = useLoadedState();
  const qc = useQueryClient();
  const focused = useIsFocused();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, staleTime: 10 * 60_000 });
  const [phase, setPhase] = useState<Phase>('listening');
  // A request is on its way, over what is on the screen.
  const [thinking, setThinking] = useState(false);
  // What they said last, until there is a plan for it.
  const [unsent, setUnsent] = useState('');
  const [plan, setPlan] = useState<AssistantPlan | null>(null);
  const [busy, setBusy] = useState<'answer' | 'apply' | 'start' | null>(null);
  const [saved, setSaved] = useState<{ list: ApplyResult['applied']; until: number; undone: boolean } | null>(null);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  // Going back with something that is not saved: from the plan, or from this page.
  const [leaving, setLeaving] = useState<'plan' | 'page' | null>(null);
  const [choosing, setChoosing] = useState<(FocusPreset & { over: boolean }) | null>(null);
  const [listenKey, setListenKey] = useState(0);
  const [typing, setTyping] = useState(false);
  const [listenError, setListenError] = useState<string | null>(null);
  const [turn, setTurnState] = useState<Turn>('idle');
  const [liveOn, setLiveOn] = useState(true);
  // Voice mode: after each reply, listen again on its own.
  const live = useRef(true);
  // Every step bumps this; a step that finds it changed was overtaken (by a tap) and stops.
  const turnId = useRef(0);
  // The step the current recording belongs to, and what its words are for.
  const listening = useRef<number | null>(null);
  const listenFor = useRef<Listen>({ kind: 'request' });
  // A call was asked for: this page is done as soon as the phone rings.
  const called = useRef(false);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const planRef = useRef(plan);
  planRef.current = plan;
  const turnRef = useRef<Turn>('idle');
  const voice = useVoice({ endOnPause: true, onAutoStop: (t, why, error) => heard(t, why, error) });

  const setTurn = (t: Turn) => {
    turnRef.current = t;
    setTurnState(t);
  };

  useEffect(
    () => () => {
      turnId.current += 1;
      stopReply();
    },
    [],
  );

  const sttOff = health.data?.speech_to_text.configured === false;
  // while the clip uploads, the bar says so
  const shownTurn: Turn = turn === 'listening' && voice.phase === 'transcribing' ? 'thinking' : turn;
  const lang: ReplyLanguage = plan?.reply_language ?? (state.profile.language === 'ur-Latn' ? 'ur-Latn' : 'en');
  /** Ready to be saved, and not taken out by hand. */
  const ready = plan?.actions.filter((a) => a.status === 'ok' && saves(a) && !left.has(cardKey(a))) ?? [];
  const unsaved = phase === 'review' && !thinking && ready.length > 0;
  /** The state as it is now, also in a step that began before the last change. */
  const latest = (): AppState => qc.getQueryData<AppState>(STATE_KEY) ?? state;

  const setLive = (on: boolean) => {
    live.current = on;
    setLiveOn(on);
  };

  /** A tap takes over: stop talking and listening. */
  const interrupt = () => {
    turnId.current += 1;
    listening.current = null;
    stopReply();
    voice.cancel();
    setTurn('idle');
  };

  // The voice belongs to this screen: it rests while another one is open, and when the app
  // is left (a real call, the lock button). Asking for the microphone also leaves the app
  // for a moment, but nobody is talking then.
  const rest = useRef(() => undefined as void);
  rest.current = () => {
    if (turnRef.current === 'idle') return;
    setLive(false);
    interrupt();
  };
  useEffect(() => {
    if (!focused) rest.current();
  }, [focused]);
  useEffect(() => {
    const sub = AppStatus.addEventListener('change', (s) => {
      if (s === 'active') return;
      rest.current();
      if (called.current) {
        called.current = false;
        goBack();
      }
    });
    return () => sub.remove();
  }, [goBack]);

  const listenNow = async (next: Listen, id = ++turnId.current) => {
    listenFor.current = next;
    try {
      await voice.start();
      if (id !== turnId.current) {
        voice.cancel();
        return;
      }
      listening.current = id;
      setTurn('listening');
    } catch (err) {
      if (id !== turnId.current) return;
      setLive(false);
      setTurn('idle');
      if (phaseRef.current === 'listening') {
        setListenError(errorMessage(err));
        setTyping(true);
      } else {
        showBanner(errorMessage(err), 'danger');
      }
    }
  };

  /** Speaks, when replies are spoken. False: something else took over meanwhile. */
  const say = async (what: Line | null, language: ReplyLanguage): Promise<boolean> => {
    const id = ++turnId.current;
    listening.current = null;
    await voice.cancel();
    if (id !== turnId.current) return false;
    if (what?.text && state.profile.speak_replies) {
      setTurn('speaking');
      await speakReply({ text: what.text, tts: what.tts, language }).catch(() => undefined);
    }
    return id === turnId.current;
  };

  /** Say it, then in voice mode listen for `next`. */
  const converse = async (what: Line | null, language: ReplyLanguage, next: Listen | null) => {
    if (!(await say(what, language))) return;
    const id = turnId.current;
    if (!live.current || !next) {
      setTurn('idle');
      return;
    }
    await pause(400); // let the speaker go quiet before the mic opens
    if (id !== turnId.current) return;
    await listenNow(next, id);
  };

  /** What was said (from a pause, the time limit, or the Done button). */
  const heard = (t: Transcript | null, why: AutoStop | 'tap', error?: unknown) => {
    const id = listening.current;
    if (id === null || id !== turnId.current) return; // a tap took over meanwhile
    listening.current = null;
    setTurn('idle');
    if (error) {
      // the clip didn't reach the server or couldn't be read: say why
      if (phaseRef.current === 'listening') setListenError(errorMessage(error));
      else {
        setLive(false);
        showBanner(errorMessage(error), 'danger');
      }
      return;
    }
    const text = t?.text?.trim();
    if (!text) {
      if (phaseRef.current === 'listening') {
        setListenError(why === 'quiet' ? 'I didn’t hear anything. Tap the mic and try again, or type it.' : 'I didn’t catch that. Tap the mic and try again, or type it.');
      } else {
        setLive(false); // nothing said: the voice rests until you tap the mic
      }
      return;
    }
    const meta = { confidence: t?.confidence ?? null, language: t?.language ?? null };
    const target = listenFor.current;
    const language = planRef.current?.reply_language ?? lang;
    if (target.kind === 'request') return void ask(text, meta);
    if (target.kind === 'answer') return void answer(target.index, text);
    const short = shortAnswer(text);
    if (target.kind === 'confirm') {
      if (short === 'yes') return void apply();
      if (short === 'no') {
        setLeft(new Set(plan?.actions.filter(saves).map(cardKey)));
        return void converse(joinLines(line('notSaved', language), line('more', language)), language, { kind: 'more' });
      }
      return void ask(text, meta);
    }
    if (short === 'no' || short === 'enough') {
      setLive(false);
      return void converse(line('bye', language), language, null);
    }
    if (short === 'yes') return void converse(line('goAhead', language), language, { kind: 'request' });
    void ask(text, meta);
  };

  /** "Call me now", "start now". `over`: this page is still needed after it. */
  const happen = async (a: AssistantAction, over: boolean) => {
    interrupt();
    setLive(false);
    if (a.type === 'call_now') {
      if (!phoneAvailable) return showBanner('Calls need the installed app.', 'danger');
      called.current = !over;
      return callMeNow(a.local_date ?? undefined);
    }
    const go = over ? router.push : router.replace;
    const start = startNow(latest(), a, new Date());
    if ('open' in start) return go({ pathname: '/focus/[id]', params: { id: start.open, start: '1' } });
    if ('ask' in start) return setChoosing({ goal_id: a.goal_id, title: a.title, minutes: a.duration_min, over });
    setBusy('start');
    try {
      const block = await api.startFocus(start);
      await qc.invalidateQueries({ queryKey: STATE_KEY });
      go({ pathname: '/focus/[id]', params: { id: block.id } });
    } catch (err) {
      showBanner(whyNot(err, latest().profile), 'danger', 5000);
    } finally {
      setBusy(null);
    }
  };

  /** Nobody waits for this plan any more; if it saved something by itself, the screens show it. */
  const dropped = (p: AssistantPlan) => {
    if (p.auto_applied) void qc.invalidateQueries({ queryKey: STATE_KEY });
  };

  /** A plan came back, for a request or an answer: say it, and then what is still open. */
  const arrived = async (p: AssistantPlan) => {
    const applied = p.auto_applied && p.applied ? p.applied : null;
    setPlan(p);
    planRef.current = p;
    if (applied) {
      const id = turnId.current;
      await qc.invalidateQueries({ queryKey: STATE_KEY });
      if (id !== turnId.current) return;
      setSaved({ list: applied.applied, until: new Date(applied.undo_until).getTime(), undone: false });
    }
    setPhase(applied ? 'saved' : 'review');
    const now = doNow(p, applied !== null);
    if (now) {
      // a call answers for itself: at once, and also when the app was left meanwhile
      if (now.type === 'call_now' || (await say(replyLine(p), p.reply_language))) await happen(now, false);
      return;
    }
    const next = nextTurn(p, live.current ? tellAsked(p, latest(), new Date()) : null);
    void converse(live.current ? next.say : replyLine(p), p.reply_language, next.listen);
  };

  const ask = async (text: string, meta: { confidence?: number | null; language?: string | null }) => {
    interrupt();
    const id = turnId.current;
    setThinking(true);
    setUnsent(text);
    const on = phaseRef.current;
    const before = on === 'listening' ? null : planRef.current;
    const from = before ? { run_id: before.run_id, left: before.actions.filter((a) => left.has(cardKey(a))).map((a) => a.index) } : {};
    try {
      const p = await api.plan(text, { ...meta, ...from });
      if (id !== turnId.current) return dropped(p); // stopped meanwhile
      setThinking(false);
      setUnsent('');
      const now = p.auto_applied ? null : doNow(p);
      // a call or the timer in between: the plan that still waits stays
      if (now && on === 'review' && before && isOpen(before)) return await happen(now, true);
      setLeft(new Set());
      await arrived(p);
    } catch (err) {
      if (id !== turnId.current) return;
      const why = err instanceof ApiError && err.code === 'ai_not_configured' ? 'The assistant isn’t set up on the server yet (its AI key is missing).' : errorMessage(err);
      setThinking(false);
      setLive(false);
      if (before) return showBanner(why, 'danger');
      setListenError(why);
      setTyping(true);
      setListenKey((k) => k + 1);
    }
  };

  const answer = async (index: number, value: string) => {
    const current = planRef.current;
    if (!current) return;
    interrupt();
    const id = turnId.current;
    setBusy('answer');
    if (live.current) setTurn('thinking');
    try {
      const next = await api.answer(current.run_id, index, value);
      if (id !== turnId.current) return dropped(next);
      setBusy(null);
      await arrived(next);
    } catch (err) {
      if (id !== turnId.current) return;
      showBanner(errorMessage(err), 'danger');
      setLive(false);
      setTurn('idle');
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    const current = planRef.current;
    if (!current || !ready.length) return;
    interrupt();
    setBusy('apply');
    if (live.current) setTurn('thinking');
    try {
      const r = await api.apply(current.run_id, ready.map((a) => a.index));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
      const until = new Date(r.undo_until).getTime();
      await qc.invalidateQueries({ queryKey: STATE_KEY });
      setSaved({ list: r.applied, until, undone: false });
      setPhase('saved');
      const language = current.reply_language;
      const now = doNow(current, true);
      if (now) {
        if (now.type === 'call_now' || (await say(line('done', language), language))) await happen(now, false);
      } else if (live.current) void converse(joinLines(line('done', language), line('more', language)), language, { kind: 'more' });
      else setTurn('idle');
    } catch (err) {
      showBanner(err instanceof ApiError && err.code === 'clash' ? 'Something changed meanwhile and a time is taken now. Nothing was saved.' : errorMessage(err), 'danger');
      setLive(false);
      setTurn('idle');
    } finally {
      setBusy(null);
    }
  };

  const undo = async () => {
    if (!plan) return;
    interrupt();
    try {
      await api.undo(plan.run_id);
      setSaved((s) => s && { ...s, undone: true });
      await qc.invalidateQueries({ queryKey: STATE_KEY });
    } catch (err) {
      showBanner(errorMessage(err), 'danger');
    }
  };

  /** The mic on Review or Saved: voice mode on, listening for what this screen needs. */
  const talk = () => {
    setLive(true);
    const p = planRef.current;
    void converse(null, lang, phase === 'review' && p ? nextTurn(p).listen : { kind: 'request' });
  };

  const voiceBar: VoiceControls = {
    live: liveOn,
    onSkip: () => {
      // end the reply and listen now
      setLive(true);
      stopReply();
    },
    onSendNow: async () => {
      try {
        heard(await voice.stop(), 'tap');
      } catch (err) {
        heard(null, 'tap', err);
      }
    },
    onEnd: () => {
      setLive(false);
      interrupt();
    },
  };

  /** Back to the first screen, by voice or typing as before. */
  const startOver = () => {
    interrupt();
    setLive(!typing);
    setListenError(null);
    setListenKey((k) => k + 1);
    setPhase('listening');
  };

  /** Stop waiting for an answer: what was on the screen is still there. */
  const stopThinking = () => {
    interrupt();
    setThinking(false);
    if (phase === 'listening') startOver();
  };

  /** Going back from the plan, or from this page; first ask about what is not saved. */
  const leave = (from: 'plan' | 'page') => {
    setLeaving(null);
    if (from === 'page') goBack();
    else startOver();
  };
  const askFirst = (from: 'plan' | 'page') => {
    interrupt();
    setLive(false);
    setLeaving(from);
  };
  const onBackKey = useRef(() => undefined as void);
  onBackKey.current = () => (thinking ? stopThinking() : askFirst('page'));
  const catchesBack = focused && (thinking || unsaved);
  useEffect(() => {
    if (!catchesBack) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onBackKey.current();
      return true;
    });
    return () => back.remove();
  }, [catchesBack]);

  const typed = (text: string) => {
    setLive(false);
    void ask(text, {});
  };

  const credit = health.data
    ? `Speech to text by ${health.data.speech_to_text.provider} · Planning by ${health.data.llm.provider}`
    : 'Speech to text by Whisper and AssemblyAI · Planning by Groq';

  if (phase === 'listening' || thinking) {
    return (
      <DarkTheme>
        <DarkBars />
        {thinking ? (
          <Thinking onCancel={stopThinking} />
        ) : (
          <Listening
            key={listenKey}
            voice={voice}
            typing={typing || sttOff}
            onTyping={(on) => {
              setListenError(null);
              setLive(!on);
              if (on) interrupt();
              setTyping(on);
            }}
            error={listenError ?? (sttOff ? 'Voice isn’t set up on the server yet, so type instead.' : null)}
            onStart={() => {
              setListenError(null);
              setLive(true);
              void listenNow({ kind: 'request' });
            }}
            onStop={voiceBar.onSendNow}
            onText={typed}
            unsent={unsent}
            credit={credit}
          />
        )}
      </DarkTheme>
    );
  }
  return (
    <>
      {phase === 'review' && plan ? (
        <Review
          plan={plan}
          busy={busy}
          turn={shownTurn}
          level={voice.level}
          left={left}
          onLeave={(a) =>
            setLeft((was) => {
              const next = new Set(was);
              if (!next.delete(cardKey(a))) next.add(cardKey(a));
              return next;
            })
          }
          onAnswer={answer}
          onApply={apply}
          onDo={(a) => happen(a, isOpen(plan))}
          onBack={() => (unsaved ? askFirst('plan') : startOver())}
          unsent={unsent}
          onNext={typed}
          onTalk={talk}
          voiceBar={voiceBar}
        />
      ) : phase === 'saved' && plan && saved ? (
        <Saved
          plan={plan}
          saved={saved.list}
          undoUntil={saved.until}
          undone={saved.undone}
          turn={shownTurn}
          level={voice.level}
          onUndo={undo}
          unsent={unsent}
          onNext={typed}
          onTalk={talk}
          voiceBar={voiceBar}
        />
      ) : null}
      <FocusNowSheet visible={choosing !== null} preset={choosing ?? undefined} replace={!choosing?.over} onClose={() => setChoosing(null)} />
      <SaveFirst
        changes={leaving && unsaved ? ready : null}
        onSave={() => {
          setLeaving(null);
          void apply();
        }}
        onDrop={() => leaving && leave(leaving)}
        onClose={() => setLeaving(null)}
      />
    </>
  );
}
