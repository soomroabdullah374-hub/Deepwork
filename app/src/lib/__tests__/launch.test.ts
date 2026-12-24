import { describe, expect, it } from '@jest/globals';
import { DIVE, door, FULL, INTRO, layer, letter, MARK, mark, motto, O, REST, ring, step } from '../launch';

const steps = (n: number, to = 1) => Array.from({ length: n + 1 }, (_, i) => (i / n) * to);

describe('the starting animation', () => {
  it('begins as the very picture the phone shows while the app loads', () => {
    expect(mark(0)).toMatchObject({ scale: 1, moved: 0, landed: false });
    expect(ring(mark(0).run)).toEqual({ turn: 0, length: FULL, dot: 0 });
    for (const i of [0, 1, 2]) expect(layer(0, i, 0)).toBe(0);
    for (const i of [0, 1, 4]) expect(letter(0, i, 0).opacity).toBe(0);
    expect(motto(0, 0).opacity).toBe(0);
    expect(door(0, 500)).toEqual({ closed: FULL, rim: 0, page: 0, cover: 1 });
  });

  it('takes the ring once around: it never breaks, and the dot only runs forward', () => {
    let dot = -1;
    for (const x of steps(200)) {
      const r = ring(x);
      expect(r.length).toBeGreaterThan(20);
      expect(r.length).toBeLessThanOrEqual(FULL + 1e-9);
      expect(r.dot).toBeGreaterThanOrEqual(dot);
      dot = r.dot;
    }
    expect(ring(1)).toEqual({ turn: 360, length: FULL, dot: 360 });
  });

  it('lands as the "o" of the word, at its size and in its place', () => {
    const m = mark(INTRO);
    expect(m.scale * MARK).toBeCloseTo(O);
    expect(m).toMatchObject({ moved: 1, landed: true });
    // the small ring takes over only once the big one stands still on top of it
    const first = steps(INTRO, INTRO).find((t) => mark(t).landed) ?? 0;
    expect(mark(first).moved).toBe(1);
  });

  it('has every letter and the line below in place at the end', () => {
    for (const i of [0, 1, 2, 3, 4]) {
      expect(letter(INTRO, i, 0).opacity).toBe(1);
      expect(Math.abs(letter(INTRO, i, 0).away)).toBeLessThan(0.05);
    }
    expect(motto(INTRO, 0)).toEqual({ opacity: 1, down: 0 });
  });

  it('opens the way into the app through the "o", and the page comes up inside while it still grows', () => {
    const reach = 520; // from the "o" to the farthest corner
    let page = 0;
    for (const d of steps(DIVE)) {
      const at = door(d, reach);
      expect(at.page).toBeGreaterThanOrEqual(page);
      expect(at.rim).toBeGreaterThanOrEqual(at.page);
      // the page shows once most of the screen is open, never through the dark layers
      if (at.cover < 0.9) expect(at.page).toBeGreaterThan(reach * 0.75);
      page = at.page;
    }
    expect(door(1, reach)).toMatchObject({ cover: 0 });
    // nobody looks at an empty page: half of it is there when the circle reaches the corners
    const open = steps(DIVE).find((d) => door(d, reach).page >= reach) ?? 1;
    expect(door(open, reach).cover).toBeLessThan(0.5);
    for (const i of [0, 4]) expect(letter(INTRO, i, 1).opacity).toBe(0);
  });

  it('holds the picture when something takes long, and still gets to the end on a slow phone', () => {
    const film = (frame: (n: number) => number) => {
      let at = 0;
      let long = 0;
      let took = 0;
      let jump = 0;
      for (let n = 0; at < INTRO + REST + DIVE; n++) {
        const moved = step(frame(n), long);
        if (moved.long) long++;
        at += moved.by;
        took += frame(n);
        jump = Math.max(jump, moved.by);
      }
      return { took, jump };
    };
    const whole = INTRO + REST + DIVE;
    // 60 pictures a second, and the page behind it makes one of them wait for most of a second
    expect(film(() => 1000 / 60).took).toBeCloseTo(whole, -2);
    const once = film((n) => (n === 20 ? 800 : 1000 / 60));
    expect(once.jump).toBeLessThanOrEqual(40);
    expect(once.took).toBeLessThan(whole + 850);
    // 10 and 4 pictures a second: nearly as long as on any other phone, not five times as long
    expect(film(() => 100).took).toBeLessThan(whole + 600);
    expect(film(() => 250).took).toBeLessThan(whole + 1300);
  });
});
