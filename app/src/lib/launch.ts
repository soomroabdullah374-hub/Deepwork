// The starting animation as numbers: where everything is at every moment.
//
// The logo the phone shows while the app loads begins to move: the dot pulls the ring once
// around, the logo sinks and darker layers open behind it, it lands as the "o" of DeepWork,
// and in the end the way into the app leads through that "o".

/** The logo in assets/splash-icon.png as the phone shows it (132 dp wide, the logo fills 86 % of it). */
export const MARK = 114;
export const WORD = 44;
/** The "o" of the word, and where its ring begins and ends, counted from its middle. */
export const O = WORD * 0.56;
const RIM = O * 0.455;
const HOLE = O * 0.305;

/** From the first movement until everything stands, in ms; then it can be read; then the way in. */
export const INTRO = 1240;
export const REST = 160;
export const DIVE = 480;
/** One more round of the ring, for as long as the app is not ready. */
export const ROUND = 1100;

export const FULL = 288; // the ring is 80 % of a circle, in degrees
const TURN = 360;

/** A frame that takes more, in ms, was held up by something. */
const LONG = 40;

/**
 * How far it goes in one frame: `since` the last one, after so many `long` ones. A long frame
 * holds the picture for a moment, it does not jump ahead: something was being built. After a
 * few of them the phone is simply slow. From then on the clock counts, or the animation would
 * take many times as long there.
 */
export function step(since: number, long: number) {
  'worklet';
  return { by: Math.min(since, long < 5 ? LONG : 250), long: since > LONG };
}

const clamp = (x: number) => {
  'worklet';
  return x < 0 ? 0 : x > 1 ? 1 : x;
};
/** How far `t` is on its way from `from` to `to`, 0 to 1. */
export const part = (t: number, from: number, to: number) => {
  'worklet';
  return clamp((t - from) / (to - from));
};
const inOut = (x: number) => {
  'worklet';
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};
const out = (x: number) => {
  'worklet';
  return 1 - (1 - x) ** 4;
};
/** Goes a little too far and comes back. */
const settle = (x: number) => {
  'worklet';
  return 1 + 2.3 * (x - 1) ** 3 + 1.3 * (x - 1) ** 2;
};
const mix = (a: number, b: number, x: number) => {
  'worklet';
  return a + (b - a) * x;
};

/**
 * The ring while the dot runs around once, in degrees: `turn` is where it begins, `length`
 * how long it is. The dot stays 36° ahead of its end. It begins and ends as the logo.
 */
export function ring(x: number) {
  'worklet';
  const tail = TURN * inOut(part(x, 0, 0.62));
  const head = FULL + TURN * inOut(part(x, 0.1, 1));
  return { turn: tail, length: head - tail, dot: head - FULL };
}

/** The logo on its way down: it lifts a little, then sinks to the size and place of the "o". */
export function mark(t: number) {
  'worklet';
  const lift = inOut(part(t, 60, 260)) * 0.06;
  const sink = inOut(part(t, 230, 860));
  return { scale: mix(1 + lift, O / MARK, sink), moved: sink, run: part(t, 120, 900), landed: t >= 860 };
}

/** How far each of the three layers is open. The widest one opens first. */
export function layer(t: number, index: number, dive: number) {
  'worklet';
  return out(part(t, 250 + index * 90, 900 + index * 90)) * (1 + 0.9 * inOut(dive));
}

/** A letter comes out of the "o": the nearer to it, the earlier. `away` is 0 where it belongs. */
export function letter(t: number, order: number, dive: number) {
  'worklet';
  const from = 790 + order * 30;
  const x = part(t, from, from + 330);
  return { opacity: part(x, 0, 0.5) * (1 - part(dive, 0.05, 0.4)), away: (1 - settle(x)) * (12 + order * 7) - 90 * inOut(dive) * (1 + order * 0.35) };
}

export function motto(t: number, dive: number) {
  'worklet';
  const x = out(part(t, 960, 1220));
  return { opacity: x * (1 - part(dive, 0, 0.3)), down: (1 - x) * 10 };
}

/** The way in: the ring closes, its rim runs outwards and the page of the app comes up inside it. */
export function door(dive: number, reach: number) {
  'worklet';
  const x = inOut(part(dive, 0.14, 0.9));
  return {
    closed: mix(FULL, TURN, out(part(dive, 0, 0.3))),
    rim: dive > 0.12 ? mix(RIM, reach * 1.3, x) : 0,
    page: dive > 0.12 ? mix(HOLE, reach * 1.02, x) : 0,
    /** What covers the app goes while the circle still grows: the page's words come up inside it. */
    cover: 1 - inOut(part(dive, 0.55, 0.95)),
  };
}
