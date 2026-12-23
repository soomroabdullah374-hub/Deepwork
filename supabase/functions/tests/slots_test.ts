import { assertEquals } from 'jsr:@std/assert@1';
import { suggestSlots } from '../_shared/slots.ts';
import type { Block } from '../_shared/state.ts';
import { localStamp, localToUtc } from '../_shared/time.ts';
import { makeState, NOW } from './fixtures.ts';

// NOW is Sunday 25 October 2026, 17:15 in Karachi; quiet from 23:00 to 07:00
const TZ = 'Asia/Karachi';

function taken(title: string, start: string, end: string, over: Partial<Block> = {}): Block {
  const [starts_at, ends_at] = [start, end].map((t) => localToUtc(t, TZ).toISOString());
  return { ...makeState().blocks[0], id: `b-${title}-${start}`, kind: 'commitment', goal_id: null, title, starts_at, ends_at, status: 'planned', ...over };
}
function suggest(blocks: Block[], over: Partial<Parameters<typeof suggestSlots>[2]> = {}) {
  const state = { ...makeState(), blocks };
  return suggestSlots(state, NOW, { minutes: 60, usual: '20:00', days: 7, ...over })
    .map((s) => `${localStamp(s.starts_at, TZ).replace('T', ' ').slice(5, 16)} ${s.taken ? 'x ' : ''}${s.reason}`);
}

Deno.test('the usual time, one a day, also when it is not on the half hour', () => {
  assertEquals(suggest([], { usual: '19:45' }), [
    '10-25 19:45 Whole day is free',
    '10-26 19:45 Whole day is free',
    '10-27 19:45 Whole day is free',
    '10-28 19:45 Whole day is free',
    '10-29 19:45 Whole day is free',
  ]);
});

Deno.test('all seven days are looked at, and each offers the free start nearest to the usual time', () => {
  const evenings = ['25', '26', '27', '28', '29', '30', '31'].map((d) => taken('Family', `2026-10-${d}T17:00`, `2026-10-${d}T22:00`));
  assertEquals(suggest(evenings), [
    '10-25 20:00 x Already Family',
    '10-25 22:00 Free after your Family',
    '10-26 22:00 Free after your Family',
    '10-27 22:00 Free after your Family',
    '10-28 22:00 Free after your Family',
  ]);
  assertEquals(suggest(evenings, { minutes: 120, usual: '19:00' }).slice(0, 3), [
    '10-26 19:00 x Already Family', // nothing fits today any more
    '10-26 15:00 Afternoon is open',
    '10-27 15:00 Afternoon is open',
  ]);
  // only the last two evenings are free
  const full = ['25', '26', '27', '28', '29'].map((d) => taken('Trip', `2026-10-${d}T00:00`, `2026-10-${d}T23:59`));
  assertEquals(suggest(full), ['10-30 20:00 Whole day is free', '10-31 20:00 Whole day is free']);
});

Deno.test('what is moved does not stand in its own way', () => {
  const session = taken('Learn Kotlin', '2026-10-26T20:00', '2026-10-26T21:00', { kind: 'session' });
  assertEquals(suggest([session], { ignore: session.id }).slice(0, 2), ['10-25 20:00 Whole day is free', '10-26 20:00 Whole day is free']);
  assertEquals(suggest([session])[1], '10-26 21:00 Free after Learn Kotlin'); // as near as 19:00, and later is easier
  // skipped and cancelled ones give their time back
  assertEquals(suggest([{ ...session, status: 'skipped' }])[1], '10-26 20:00 Whole day is free');
});

Deno.test('nothing in the past, in the quiet hours or over their edge', () => {
  const at = (now: string, want: { minutes: number; usual: string }) =>
    suggestSlots({ ...makeState(), blocks: [] }, localToUtc(now, TZ), { days: 1, ...want }).map((s) => localStamp(s.starts_at, TZ));
  // 20:00 is over at 21:45, and an hour before 23:00 starts at 22:00 at the latest
  assertEquals(at('2026-10-25T21:45', { minutes: 60, usual: '20:00' }), ['2026-10-25T22:00']);
  assertEquals(at('2026-10-25T21:45', { minutes: 90, usual: '20:00' }), []);
  assertEquals(at('2026-10-25T02:10', { minutes: 60, usual: '01:00' }), ['2026-10-25T07:00']);
  // a usual time inside the quiet hours was chosen by the person, so it counts
  assertEquals(at('2026-10-25T21:45', { minutes: 60, usual: '23:30' }), ['2026-10-25T23:30']);
});

Deno.test('one more session goes on a day without one, as long as there is such a day', () => {
  const own = ['26', '28'].map((d) => taken('Learn Kotlin', `2026-10-${d}T20:00`, `2026-10-${d}T21:00`, { kind: 'session' }));
  assertEquals(suggest(own, { days: 5, busy: new Set(['2026-10-26', '2026-10-28']) }), [
    '10-25 20:00 Whole day is free',
    '10-27 20:00 Whole day is free',
    '10-29 20:00 Whole day is free',
  ]);
  // every day has one: then beside it
  assertEquals(suggest(own, { days: 2, busy: new Set(['2026-10-25', '2026-10-26']) }), ['10-25 20:00 Whole day is free', '10-26 21:00 Free after Learn Kotlin']);
});
