// The app's own requests, word for word (app/src/lib/api.ts and the forms): each is taken.

import { assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { HttpError } from '../_shared/http.ts';
import { validCommitment, validDraft, validReminder, validRule } from '../_shared/valid.ts';

const refused = (run: () => unknown) => assertThrows(run, HttpError).message;

Deno.test('the steps of a new goal are drafted from its days and length; the time of day comes later', () => {
  const sent = { title: 'Learn to write unit tests', start_date: null, deadline: '2026-11-22', rule: { weekdays: [1, 2, 4], duration_min: 60 } };
  assertEquals(validDraft(sent, '2026-10-25'), {
    title: 'Learn to write unit tests',
    why: null,
    start_date: null,
    deadline: '2026-11-22',
    weekdays: [1, 2, 4],
    duration_min: 60,
    today: '2026-10-25',
  });
  assertEquals(refused(() => validDraft({ ...sent, rule: { weekdays: [], duration_min: 60 } }, '2026-10-25')), 'Pick at least one day.');
  assertEquals(refused(() => validDraft({ ...sent, title: 'ab' }, '2026-10-25')), 'The title needs 3 to 80 characters.');
});

Deno.test('a rhythm needs its time of day', () => {
  const rhythm = { weekdays: [1, 2, 4], start_time: '20:00', duration_min: 60, lead_min: null, call_lead_min: null };
  assertEquals(validRule(rhythm), rhythm);
  assertEquals(refused(() => validRule({ weekdays: [1], duration_min: 60 })), 'Pick a start time.');
});

Deno.test('something on the schedule, once and every week, with the usual times and its own', () => {
  const once = {
    title: 'Physics class', weekdays: [], start_time: '17:45', duration_min: 60, one_off_date: '2026-10-25', starts_on: null,
    note: null, focus: false, lead_min: null, call_lead_min: null,
  };
  assertEquals(validCommitment(once), once);
  const weekly = { ...once, weekdays: [1, 3], one_off_date: null, focus: true, lead_min: 0, call_lead_min: 5, note: 'Chapter 4' };
  assertEquals(validCommitment(weekly), weekly);
  assertEquals(refused(() => validCommitment({ ...weekly, lead_min: 241 })), 'Notifications are 0 to 240 minutes before.');
  // the clash check runs while there is no name yet
  assertEquals(validCommitment({ ...once, title: '' }, false).title, '');
});

Deno.test('a reminder: the usual times, a call at its time, and no call at all', () => {
  const usual = { title: 'Call the doctor', about: 'note', mode: 'call', at_time: '17:00', on_date: '2026-10-26', weekdays: [], lead_min: null, call_lead_min: null };
  assertEquals(validReminder(usual), usual);
  assertEquals(validReminder({ ...usual, lead_min: 0, call_lead_min: 0 }), { ...usual, lead_min: 0, call_lead_min: 0 });
  const note = { ...usual, mode: 'notify', on_date: null, weekdays: [0, 6], enabled: false };
  assertEquals(validReminder(note), note);
  assertEquals(refused(() => validReminder({ ...usual, on_date: null })), 'Pick a date or at least one day.');
});
