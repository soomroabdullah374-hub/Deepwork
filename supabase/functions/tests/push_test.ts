import { assert, assertEquals } from 'jsr:@std/assert@1';
import { alarmMessage, tokenIsGone } from '../_shared/push.ts';

const alarm = { user_id: 'u1', alarm_id: 'call:b1:29876543', kind: 'call' as const, at: '2026-12-22T15:00:00+00:00', tokens: ['t'] };

Deno.test('the nudge carries only the alarm id and time, urgent and short-lived', () => {
  const { message } = alarmMessage('device-token', alarm);
  assertEquals(message.token, 'device-token');
  assertEquals('notification' in message, false); // Android would show it itself and never wake the app
  assertEquals(message.data, { deepwork: 'alarm', alarm_id: 'call:b1:29876543', kind: 'call', at: '2026-12-22T15:00:00.000Z' });
  assertEquals(message.android, { priority: 'HIGH', ttl: '600s' });
});

Deno.test('tokens of removed apps are told apart from passing errors', () => {
  assert(tokenIsGone(404, ''));
  assert(tokenIsGone(400, '{"error":{"message":"The registration token is not a valid FCM registration token"}}'));
  assert(tokenIsGone(403, '{"error":{"details":[{"errorCode":"SENDER_ID_MISMATCH"}]}}'));
  assert(!tokenIsGone(500, 'internal'));
  assert(!tokenIsGone(400, '{"error":{"message":"Invalid JSON payload"}}'));
});
