import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { EVAL_CONTEXT } from '../_shared/assistant/eval.ts';
import { buildSystemPrompt, ROMAN_URDU_NOTE } from '../_shared/assistant/prompt.ts';

Deno.test('Roman Urdu readers get Roman Urdu replies, even for Urdu-script speech', () => {
  assertEquals(buildSystemPrompt(EVAL_CONTEXT).includes(ROMAN_URDU_NOTE), false);
  const prompt = buildSystemPrompt({ ...EVAL_CONTEXT, romanUrdu: true });
  assertStringIncludes(prompt, 'reads Urdu in Roman letters');
  assertStringIncludes(prompt, 'reply_language "ur-Latn"');
});

// The provider remembers a beginning it has seen before; only what comes after it counts
// against the minute's limit.
Deno.test('two people at different times share the whole beginning of the prompt', () => {
  const one = buildSystemPrompt(EVAL_CONTEXT);
  const other = buildSystemPrompt({
    ...EVAL_CONTEXT, timezone: 'Europe/London', nowLocal: 'Monday 3 January 2028, 09:15', weekday: 'Monday', today: '2028-01-03',
    calendar: 'today (aaj) = Mon 2028-01-03', goals: [], sessions: [], commitments: [], reminders: [], facts: '',
  });
  let same = 0;
  while (same < other.length && one[same] === other[same]) same++;
  assert(same > other.length * 0.95, `only ${same} of ${other.length} characters are the same`);
  assert(!/\{\{|\}\}/.test(one), 'nothing is left to fill in');
});

Deno.test('later the same minute-by-minute part is all that changed', () => {
  const now = buildSystemPrompt(EVAL_CONTEXT);
  const later = buildSystemPrompt({ ...EVAL_CONTEXT, nowLocal: 'Sunday 25 October 2026, 17:16' });
  let same = 0;
  while (same < now.length && now[same] === later[same]) same++;
  assert(now.length - same < 80, `${now.length - same} characters after the first change`);
  assertStringIncludes(now, `Now is ${EVAL_CONTEXT.nowLocal} (${EVAL_CONTEXT.weekday}).`);
  assertStringIncludes(now, EVAL_CONTEXT.calendar);
  assertStringIncludes(now, EVAL_CONTEXT.facts);
});
