// The starting animation. It lies over the app and takes over the logo exactly where the
// phone's own splash screen has it. The first page is built underneath while the logo still
// stands: from the first movement on, nothing is left to do that could make it stop.

import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { Dimensions, Pressable, StyleSheet, View } from 'react-native';
import Animated, { runOnJS, type SharedValue, useAnimatedProps, useAnimatedStyle, useDerivedValue, useFrameCallback, useReducedMotion, useSharedValue } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { useFirstPageThere } from '@/lib/firstPage';
import { DIVE, door, INTRO, layer, letter, MARK, mark, motto, O, REST, ring, ROUND, step, WORD } from '@/lib/launch';
import { fonts, useTheme } from '@/lib/theme';
import { Bars, T } from '@/ui';

const IVORY = '#FAF9F5';
const KILN = '#B8532F';
/** Deeper and deeper into the kiln, with how wide each layer opens (1 is half the screen's width). */
const LAYERS = [
  { color: '#A34525', wide: 1.8 },
  { color: '#8B381D', wide: 1.3 },
  { color: '#722C16', wide: 0.84 },
];

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const R = 38;
const AROUND = 2 * Math.PI * R;

/** The logo with its ring anywhere on its way round. */
function Mark({ size, at }: { size: number; at: SharedValue<{ turn: number; length: number; dot: number }> }) {
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: `${at.value.turn}deg` }] }));
  const dot = useAnimatedStyle(() => ({ transform: [{ rotate: `${at.value.dot}deg` }] }));
  const arc = useAnimatedProps(() => ({ strokeDashoffset: AROUND - (at.value.length / 360) * AROUND }));
  const w = size * 0.15;
  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[StyleSheet.absoluteFill, turn]}>
        <Svg width={size} height={size} viewBox="0 0 100 100">
          <AnimatedCircle cx={50} cy={50} r={R} stroke={IVORY} strokeWidth={15} strokeLinecap="round" fill="none" strokeDasharray={`${AROUND} ${AROUND}`} animatedProps={arc} transform="rotate(-90 50 50)" />
        </Svg>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, dot]}>
        <View style={{ position: 'absolute', left: size * 0.277 - w / 2, top: size * 0.193 - w / 2, width: w, height: w, borderRadius: w, backgroundColor: IVORY }} />
      </Animated.View>
    </View>
  );
}

interface Moment {
  /** Milliseconds since it began to move. */
  clock: SharedValue<number>;
  /** 0 to 1: one more round of the ring while it waits. */
  spin: SharedValue<number>;
  /** 0 to 1: into the app. */
  dive: SharedValue<number>;
}

function Letter({ children, order, side, clock, dive }: Pick<Moment, 'clock' | 'dive'> & { children: string; order: number; side: -1 | 1 }) {
  const style = useAnimatedStyle(() => {
    const { opacity, away } = letter(clock.value, order, dive.value);
    // on the left it comes from the right, where the "o" is
    return { opacity, transform: [{ translateX: -side * away }] };
  });
  return (
    <Animated.Text allowFontScaling={false} style={[{ fontFamily: fonts.displayBold, fontSize: WORD, lineHeight: WORD * 1.25, letterSpacing: -0.02 * WORD, color: IVORY }, style]}>
      {children}
    </Animated.Text>
  );
}

function Layer({ index, radius, color, clock, dive }: Pick<Moment, 'clock' | 'dive'> & { index: number; radius: number; color: string }) {
  const style = useAnimatedStyle(() => ({ transform: [{ scale: layer(clock.value, index, dive.value) }] }));
  return <Animated.View style={[{ position: 'absolute', width: radius * 2, height: radius * 2, borderRadius: radius, backgroundColor: color }, style]} />;
}

/** The whole picture at one moment. `onReady` once it knows where the "o" of the word is. */
export function LaunchPicture({ clock, spin, dive, page, screen, onReady }: Moment & { page: string; screen: { width: number; height: number }; onReady?: () => void }) {
  const [row, setRow] = useState<{ width: number; height: number } | null>(null);
  const [slot, setSlot] = useState<{ x: number; y: number } | null>(null);
  // from the middle of the screen to the middle of the "o"
  const dx = row && slot ? slot.x + (O - row.width) / 2 : 0;
  const dy = row && slot ? slot.y + (O - row.height) / 2 : 0;
  const reach = Math.hypot(screen.width / 2 + Math.abs(dx), screen.height / 2 + Math.abs(dy));
  const known = Boolean(row && slot);
  useEffect(() => {
    if (known) onReady?.();
  }, [known, onReady]);

  const falling = useDerivedValue(() => ring(mark(clock.value).run));
  const landed = useDerivedValue(() => (dive.value > 0 ? { turn: 0, length: door(dive.value, 1).closed, dot: 0 } : ring(spin.value)));
  const big = useAnimatedStyle(() => {
    const m = mark(clock.value);
    return { opacity: m.landed ? 0 : 1, transform: [{ translateX: dx * m.moved }, { translateY: dy * m.moved }, { scale: m.scale }] };
  }, [dx, dy]);
  const small = useAnimatedStyle(() => ({ opacity: mark(clock.value).landed ? 1 : 0 }));
  const words = useAnimatedStyle(() => {
    const { opacity, down } = motto(clock.value, dive.value);
    return { opacity, transform: [{ translateY: WORD * 1.1 + down }] };
  });
  const rim = useAnimatedStyle(() => ({ transform: [{ translateX: dx }, { translateY: dy }, { scale: door(dive.value, reach).rim / reach }] }), [dx, dy, reach]);
  const inside = useAnimatedStyle(() => ({ transform: [{ translateX: dx }, { translateY: dy }, { scale: door(dive.value, reach).page / reach }] }), [dx, dy, reach]);
  const disc = { position: 'absolute', width: reach * 2, height: reach * 2, borderRadius: reach } as const;

  return (
    <View style={{ flex: 1, backgroundColor: KILN, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      {LAYERS.map((l, i) => (
        <Layer key={l.color} index={i} radius={(Math.min(screen.width, screen.height) / 2) * l.wide} color={l.color} clock={clock} dive={dive} />
      ))}
      <View style={{ position: 'absolute', flexDirection: 'row', alignItems: 'baseline' }} onLayout={(e) => setRow(e.nativeEvent.layout)}>
        {[...'DeepW'].map((x, i, all) => (
          <Letter key={i} order={all.length - 1 - i} side={-1} clock={clock} dive={dive}>
            {x}
          </Letter>
        ))}
        <View style={{ width: O, height: O, marginHorizontal: WORD * 0.02 }} onLayout={(e) => setSlot(e.nativeEvent.layout)}>
          <Animated.View style={small}>
            <Mark size={O} at={landed} />
          </Animated.View>
        </View>
        {[...'rk'].map((x, i) => (
          <Letter key={i} order={i} side={1} clock={clock} dive={dive}>
            {x}
          </Letter>
        ))}
      </View>
      <Animated.View style={[{ position: 'absolute' }, words]}>
        <T variant="body" color={IVORY} style={{ fontFamily: fonts.uiMedium }}>
          Show up. Go deep.
        </T>
      </Animated.View>
      <Animated.View style={[{ position: 'absolute' }, big]}>
        <Mark size={MARK} at={falling} />
      </Animated.View>
      <Animated.View style={[disc, { backgroundColor: IVORY }, rim]} />
      <Animated.View style={[disc, { backgroundColor: page }, inside]} />
    </View>
  );
}

/**
 * So long, in ms, the logo stands still at most. While the phone's account is being checked there
 * is nothing to hold it up, so it soon moves and says that the app is alive. A page that is being
 * built gets more time: it would make a moving picture stop.
 */
const PATIENCE = { account: 700, page: 3000 };

/** Runs `done` once the phone has drawn so many more pictures. */
function afterFrames(count: number, done: () => void): () => void {
  let left = count;
  let id = requestAnimationFrame(function next() {
    if (--left) id = requestAnimationFrame(next);
    else done();
  });
  return () => cancelAnimationFrame(id);
}

/** Covers the app until it is `ready` and the animation has come to its end. A tap makes it hurry. */
export function Launch({ ready, onGone }: { ready: boolean; onGone: () => void }) {
  const { c } = useTheme();
  const built = useFirstPageThere() && ready;
  const [drawn, setDrawn] = useState(false);
  const [waited, setWaited] = useState(0);
  const reduced = useReducedMotion();
  const clock = useSharedValue(reduced ? INTRO : 0);
  const spin = useSharedValue(0);
  const dive = useSharedValue(0);
  const still = useSharedValue(0);
  const speed = useSharedValue(1);
  const open = useSharedValue(false);
  const long = useSharedValue(0);

  const frames = useFrameCallback(({ timeSincePreviousFrame }) => {
    const next = step(timeSincePreviousFrame ?? 0, long.value);
    if (next.long) long.value += 1;
    const passed = next.by * speed.value;
    const way = reduced ? still : dive;
    if (way.value >= 1) return;
    if (clock.value < INTRO + REST) clock.value += passed;
    else if (open.value && spin.value === 0) {
      way.value = Math.min(1, way.value + passed / DIVE);
      if (way.value === 1) runOnJS(onGone)();
    } else if (!reduced) spin.value = spin.value + passed / ROUND >= 1 ? 0 : spin.value + passed / ROUND;
  }, false);
  const { setActive } = frames;
  const [known, setKnown] = useState(false);
  useEffect(() => (built ? afterFrames(3, () => setDrawn(true)) : undefined), [built]);
  useEffect(() => {
    const timers = Object.values(PATIENCE).map((ms) => setTimeout(() => setWaited(ms), ms));
    return () => timers.forEach(clearTimeout);
  }, []);
  const moves = known && (drawn || waited >= (ready ? PATIENCE.page : PATIENCE.account));
  useEffect(() => {
    if (!moves) return;
    // Two frames later the first picture is on the screen. It is the same as the phone's own.
    return afterFrames(2, () => {
      SplashScreen.hide();
      setActive(true);
    });
  }, [moves, setActive]);
  useEffect(() => {
    open.value = built && drawn;
  }, [built, drawn, open]);
  useEffect(() => {
    if (!ready) return;
    // Whatever happens to the animation, it must never keep anyone out of the app.
    const enough = setTimeout(onGone, 5000);
    return () => clearTimeout(enough);
  }, [onGone, ready]);

  const cover = useAnimatedStyle(() => ({ opacity: reduced ? 1 - still.value : door(dive.value, 1).cover }));
  return (
    // It fades as one picture: each layer by itself would let the colours below shine through.
    <Animated.View needsOffscreenAlphaCompositing style={[StyleSheet.absoluteFill, cover]}>
      <Bars on="dark" />
      <Pressable style={{ flex: 1 }} accessibilityRole="image" accessibilityLabel="DeepWork. Show up. Go deep." onPress={() => (speed.value = 3)}>
        <LaunchPicture clock={clock} spin={spin} dive={dive} page={c.bg} screen={Dimensions.get('screen')} onReady={() => setKnown(true)} />
      </Pressable>
    </Animated.View>
  );
}
