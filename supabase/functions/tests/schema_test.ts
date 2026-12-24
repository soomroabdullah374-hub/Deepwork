import { assert, assertEquals } from 'jsr:@std/assert@1';
import { CallReplySchema } from '../_shared/assistant/call.ts';
import { PlanSchema } from '../_shared/assistant/schema.ts';

const action = (over: Record<string, unknown>) => ({
  type: 'add_commitment',
  summary: 'Add Gym',
  title: null,
  goal_id: null,
  session_id: null,
  commitment_id: null,
  start_local: null,
  duration_min: null,
  repeat_weekdays: null,
  scope: null,
  rule: null,
  question: null,
  options: null,
  expect_free: null,
  ...over,
});

Deno.test('plan validation normalises small slips', () => {
  const plan = PlanSchema.parse({
    reply_language: 'en',
    reply_text: 'x'.repeat(400),
    reply_tts: 'ok',
    actions: [
      action({ title: 'Gym', start_local: '2026-10-26 19:00:00', duration_min: 2000, repeat_weekdays: [7, 0, 3] }),
      action({ type: 'update_rule', goal_id: 'g', rule: { weekdays: [], start_time: '8:30', duration_min: null } }),
      action({ type: 'clarify', question: 'Which day?', options: ['a', 'b', 'c', 'd'] }),
    ],
  });
  assertEquals(plan.reply_text.length, 280);
  const [add, rule, ask] = plan.actions;
  assertEquals(add.start_local, '2026-10-26T19:00');
  assertEquals(add.duration_min, 1440);
  assertEquals(add.repeat_weekdays, [0, 3]);
  assertEquals(add.goal_id, undefined);
  assertEquals(rule.rule?.weekdays, undefined);
  assertEquals(rule.rule?.start_time, '08:30');
  assertEquals(ask.options?.length, 3);
});

Deno.test('plan validation rejects what cannot be repaired', () => {
  assert(!PlanSchema.safeParse({ reply_language: 'fr', reply_text: '', reply_tts: '', actions: [] }).success);
  assert(!PlanSchema.safeParse({
    reply_language: 'en', reply_text: '', reply_tts: '', actions: [action({ start_local: 'tomorrow 7pm' })],
  }).success);
  assert(!PlanSchema.safeParse({
    reply_language: 'en', reply_text: '', reply_tts: '', actions: [action({ type: 'delete_everything' })],
  }).success);
});

Deno.test('the newer actions: 0 minutes is an answer, dates may carry a time', () => {
  const [alerts, goal, call] = PlanSchema.parse({
    reply_language: 'ur-Latn', reply_text: '', reply_tts: '',
    actions: [
      action({ type: 'set_alerts', lead_min: 15, call_lead_min: 0 }),
      action({ type: 'add_goal', title: 'Python', from_date: '2026-11-01', until_date: '2027-01-15T00:00', rule: { weekdays: [1], start_time: '21:00:00', duration_min: 60 } }),
      action({ type: 'add_reminder', mode: 'call', start_local: '2026-10-25T18:30', title: ' ' }),
    ],
  }).actions;
  assertEquals([alerts.lead_min, alerts.call_lead_min], [15, 0]);
  assertEquals([goal.from_date, goal.until_date, goal.rule?.start_time], ['2026-11-01', '2027-01-15', '21:00']);
  assertEquals([call.mode, call.title, call.focus], ['call', undefined, undefined]);
});

Deno.test('a title begins with a capital letter, however it was said', () => {
  const titles = (...list: string[]) =>
    PlanSchema.parse({ reply_language: 'en', reply_text: '', reply_tts: '', actions: list.map((title) => ({ type: 'add_commitment', summary: '', title })) }).actions.map((a) => a.title);
  assertEquals(titles('gym', ' doctor appointment', 'Python study', 'ammi ko phone karna'), ['Gym', 'Doctor appointment', 'Python study', 'Ammi ko phone karna']);
  assertEquals(titles('iPhone repair', 'امی کو فون کرنا', '5 km run'), ['iPhone repair', 'امی کو فون کرنا', '5 km run']);
  // the same on a call
  const said = (title: string | null) => CallReplySchema.parse({ heard: '', reply: 'Okay.', action: { type: 'add', title }, end_call: false }).action.title;
  assertEquals([said('  gym '), said('eBay parcel'), said(null)], ['Gym', 'eBay parcel', null]);
});
