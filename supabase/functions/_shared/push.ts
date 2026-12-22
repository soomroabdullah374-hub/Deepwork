// The message that nudges a phone when one of its alarms is due: pure, so it is unit-tested.
// The dispatcher does the sending (dispatcher/index.ts).

export interface DueAlarm {
  user_id: string;
  alarm_id: string;
  kind: 'notify' | 'call';
  at: string;
  tokens: string[] | null;
}

/** How long Firebase may hold it for a phone that is offline: a much later ring only confuses. */
const TTL_SECONDS = 600;

/**
 * Data only, so the app decides: it looks the alarm up by id and rings, unless it already
 * went off by itself or was cancelled since. The title never leaves the phone.
 */
export function alarmMessage(token: string, alarm: DueAlarm) {
  return {
    message: {
      token,
      data: { deepwork: 'alarm', alarm_id: alarm.alarm_id, kind: alarm.kind, at: new Date(alarm.at).toISOString() },
      android: { priority: 'HIGH', ttl: `${TTL_SECONDS}s` },
    },
  };
}

/**
 * Gone (404 / UNREGISTERED), malformed (400 "…registration token…") or from another Firebase
 * project (SENDER_ID_MISMATCH): the token will never work again.
 */
export function tokenIsGone(status: number, body: string): boolean {
  return status === 404 || /UNREGISTERED|SENDER_ID_MISMATCH/.test(body) || (status === 400 && /registration token/i.test(body));
}
