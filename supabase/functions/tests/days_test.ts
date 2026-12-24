import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { calendarLine, comingYear, daysSaid, inComingYear, noDaySaid, otherDay, planOnOtherDay, weekFromToday } from '../_shared/assistant/days.ts';
import type { Plan, PlanAction } from '../_shared/assistant/schema.ts';

const SUNDAY = '2026-10-25'; // the day all of this is said on
const words = (said: string) => daysSaid(said).map((d) => d.word);
const plan = (...actions: Partial<PlanAction>[]) => ({ actions }) as unknown as Plan;
const at = (start_local: string, more: Partial<PlanAction> = {}): Partial<PlanAction> => ({ type: 'add_commitment', start_local, ...more });
const looksAgain = (said: string, ...actions: Partial<PlanAction>[]) => planOnOtherDay(plan(...actions), said, SUNDAY) !== null;

Deno.test('the calendar puts every word right before its own date', () => {
  assertEquals(
    calendarLine(SUNDAY, 5),
    'today (aaj) = Sun 2026-10-25, tomorrow (kal) = Mon 2026-10-26, day after tomorrow (parson) = Tue 2026-10-27, Wed 2026-10-28, Thu 2026-10-29',
  );
});

Deno.test('the days in their words, in all three ways of writing', () => {
  assertEquals(words("What's on tomorrow? And Friday's class?"), ['tomorrow', 'fridays']);
  assertEquals(words('the day after tomorrow at 5'), ['parson']);
  assertEquals(words('budh ko 6 baje gym, juma ko bhi'), ['budh', 'juma']);
  assertEquals(words('کل شام سات بجے جم، جمعرات کو بھی'), ['کل', 'جمعرات']);
  assertEquals(words('hafte ko 5 baje cricket'), ['saturday']);
  assertEquals(words('aaj nahi, kal kar do'), ['kal']);
  assertEquals(words('aaj kal bohat busy hoon'), []);
  assertEquals(words('gym at 6, 15 minutes before'), []);
  // these leave the day open, whatever else is named
  for (const open of ['two days after Monday', 'kal se 3 din baad', 'Friday se ek din pehle', 'tomorrow, and again on 3 January', 'agle din kar do, aaj nahi', 'جمعہ سے دو دن پہلے', '15 tareekh, juma ko']) {
    assertEquals(words(open), [], open);
  }
  // "next week" moves tomorrow, but a Friday stays a Friday
  assertEquals(words('agle hafte juma ko, kal nahi'), ['juma']);
});

Deno.test('whether they said a day at all', () => {
  for (const said of [
    'Aur mujhe raat das baje call karna, ammi ko phone karna hai', 'Call me at ten', 'remind me at 6 to water the plants, please',
    'aaj kal main bhool jata hoon, 6 baje yaad dilana', 'مجھے رات دس بجے کال کرنا، امی کو فون کرنا ہے', 'Monica ko 6 baje phone karna hai, yaad dilana',
  ]) assert(noDaySaid(said), said);
  for (const said of [
    'kal raat das baje call karna', 'Call me on Friday at six', 'aaj raat 10 baje', 'tonight at ten', 'on the 26th at 6', '3 din baad 6 baje', 'agle hafte 6 baje',
    'roz raat das baje call karna', 'call me every day at ten', 'har subah 7 baje call karna', 'daily at 9', 'کل رات دس بجے', 'روز رات دس بجے کال کرنا', 'ہر صبح سات بجے',
  ]) assert(!noDaySaid(said), said);
});

Deno.test('a day they did not say is looked at again', () => {
  const slips: [string, Partial<PlanAction>][] = [
    ['Deep work tomorrow 3 to 5 pm', at('2026-10-27T15:00')],
    ['kal shaam 7 baje gym', at('2026-10-27T19:00')],
    ['parson dopahar 2 baje meeting hai', at('2026-10-28T14:00')],
    ['aaj raat 9 baje dawai yaad dilana', at('2026-10-26T21:00', { type: 'add_reminder' })],
    ['Call me on Friday at 6', at('2026-10-31T18:00', { type: 'add_reminder', mode: 'call' })],
    ['har jumeraat shaam 6 baje cricket', at('2026-10-30T18:00', { repeat_weekdays: [5] })],
    ['Give me a ring and go through my plan for tomorrow', { type: 'add_reminder', mode: 'call', from_date: '2026-10-27' }],
    ['Training class is cancelled this Thursday', { type: 'delete_commitment', scope: 'one', from_date: '2026-10-30' }],
    ["What's on tomorrow?", { type: 'show_schedule', start_local: '2026-10-27T00:00', until_date: '2026-10-27' }],
    ['جمعہ کو چھ بجے جم', at('2026-10-31T18:00')],
  ];
  for (const [said, action] of slips) assert(looksAgain(said, action), said);
  // one of two is off
  assert(looksAgain('budh ko 6 baje gym, juma ko bhi', at('2026-10-28T18:00'), at('2026-10-31T18:00')));
  assertStringIncludes(
    planOnOtherDay(plan(at('2026-10-27T15:00')), 'Deep work tomorrow 3 to 5 pm', SUNDAY)!,
    'They said "tomorrow", that is Mon 2026-10-26, but you put Tue 2026-10-27.',
  );
  assertStringIncludes(planOnOtherDay(plan(at('2026-10-31T18:00')), 'juma ko 6 baje', SUNDAY)!, '"juma", that is Fri 2026-10-30');
});

Deno.test('what is right, or can be, is left alone', () => {
  const fine: [string, ...Partial<PlanAction>[]][] = [
    ['Deep work tomorrow 3 to 5 pm', at('2026-10-26T15:00')],
    ['budh ko 6 baje gym, juma ko bhi', at('2026-10-28T18:00'), at('2026-10-30T18:00')],
    ['Gym on Friday at 6', at('2026-11-06T18:00')], // next week's
    ['tonight at 1 am', at('2026-10-26T01:00')],
    ['aaj se roz 6 baje walk', at('2026-10-26T06:00', { repeat_weekdays: [0, 1, 2, 3, 4, 5, 6] })],
    ['Monday to Friday at 8, starting Wednesday', at('2026-10-28T08:00', { repeat_weekdays: [1, 2, 3, 4, 5] })],
    ['gym Monday to Friday at 8', at('2026-10-28T08:00', { repeat_weekdays: [1, 2, 3, 4, 5] })],
    ["Move Saturday's missed session to Monday 6 pm", at('2026-10-26T18:00', { type: 'add_session' })],
    ['kal ki class 4 baje kar do', { type: 'move_session', from_date: '2026-10-26', start_local: '2026-10-26T16:00' }],
    ['kal wala session aaj 9 baje kar do', { type: 'move_session', start_local: '2026-10-25T21:00' }],
    ['Remind me tomorrow at 11, and call me on 3 January', at('2026-10-26T11:00'), at('2027-01-03T11:00')],
    ['exam Friday, remind me two days before', at('2026-10-28T18:00', { type: 'add_reminder' })],
    ['AI sessions Tuesday and Thursday from now on', { type: 'update_rule', rule: { weekdays: [2, 4] } as PlanAction['rule'] }],
    ['cancel everything tomorrow', { type: 'cancel_session', session_id: 's' }, { type: 'clarify' }],
    ['raat 9 baje dawai', at('2026-10-25T21:00', { type: 'add_reminder' })],
  ];
  for (const [said, ...actions] of fine) assertEquals(planOnOtherDay(plan(...actions), said, SUNDAY), null, said);
  assertEquals(otherDay('kal 8 baje', [], SUNDAY), null);
});

Deno.test('a week to look at begins today', () => {
  const show = (from: string, until?: string): Partial<PlanAction> => ({ type: 'show_schedule', start_local: `${from}T00:00`, until_date: until });
  const shown = (said: string, from: string, until?: string) => {
    const a = weekFromToday(plan(show(from, until)), said, SUNDAY).actions[0];
    return [a.start_local!.slice(0, 10), a.until_date];
  };
  assertEquals(shown('Show me my week', '2026-10-23', '2026-10-29'), ['2026-10-25', '2026-10-31']);
  assertEquals(shown('mera hafta dikhao', '2026-10-19', '2026-10-25'), ['2026-10-25', '2026-10-31']);
  assertEquals(shown('What does the week look like?', '2026-10-19', '2026-10-25'), ['2026-10-25', '2026-10-31']);
  // right already, one day only, or behind them on purpose
  assertEquals(shown('Show me my week', '2026-10-25', '2026-10-31'), ['2026-10-25', '2026-10-31']);
  assertEquals(shown('next week', '2026-10-26', '2026-11-01'), ['2026-10-26', '2026-11-01']);
  assertEquals(shown('What did I do on Friday?', '2026-10-23'), ['2026-10-23', undefined]);
  for (const said of ['Show me last week', 'pichla hafta dikhao', 'what was on my plan this week', 'پچھلا ہفتہ دکھاؤ']) {
    assertEquals(shown(said, '2026-10-19', '2026-10-25'), ['2026-10-19', '2026-10-25'], said);
  }
});

Deno.test('a date said near the end of the year is the coming one, not the one long gone', () => {
  const EVE = '2026-12-24';
  assertEquals(comingYear('2026-01-15', EVE), '2027-01-15');
  assertEquals(comingYear('2025-12-28', EVE), '2026-12-28');
  assertEquals(comingYear('2025-12-24', EVE), EVE);
  assertEquals(comingYear('2024-02-29', EVE), '2027-03-01');
  // the days around now, and a year they really mean, stay
  for (const date of ['2026-12-23', '2026-11-30', '2026-07-01', EVE, '2027-01-15', '2028-01-15']) assertEquals(comingYear(date, EVE), date);

  const dates = (said: string, action: Partial<PlanAction>) => {
    const a = inComingYear(plan(action), said, EVE).actions[0];
    return [a.start_local, a.from_date, a.until_date];
  };
  assertEquals(dates('Python seekhna hai 15 January tak', { type: 'add_goal', until_date: '2026-01-15' }), [undefined, undefined, '2027-01-15']);
  assertEquals(dates('Exam on 5 January at 9', { type: 'add_commitment', start_local: '2026-01-05T09:00' }), ['2027-01-05T09:00', undefined, undefined]);
  assertEquals(
    dates('gym from 1 January to 31 March', { type: 'add_commitment', from_date: '2026-01-01', until_date: '2026-03-31' }),
    [undefined, '2027-01-01', '2027-03-31'],
  );
  // looking back is looking back
  assertEquals(dates('What did I do in January?', { type: 'show_schedule', start_local: '2026-01-01T00:00', until_date: '2026-01-31' }), ['2026-01-01T00:00', undefined, '2026-01-31']);
});
