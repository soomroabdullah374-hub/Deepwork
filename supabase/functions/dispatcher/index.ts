// Dispatcher: nudges phones whose alarm is due, through Firebase Cloud Messaging (HTTP v1).
//
// The phone rings by itself from alarms on its own clock. This is the second way: a silent,
// high-priority message with the alarm's id. The phone rings on it only when that alarm
// hasn't gone off already. The database calls this function (x-cron-secret) and only when an
// alarm is due, so most minutes nothing runs at all (db/cron.sql).

import { importPKCS8, SignJWT } from 'npm:jose@5.9.6';
import { config, loadSecrets, VERSION } from '../_shared/env.ts';
import { errorResponse, fetchWithTimeout, HttpError, json } from '../_shared/http.ts';
import { hasCronSecret } from '../_shared/cron.ts';
import { serviceDb } from '../_shared/db.ts';
import { alarmMessage, type DueAlarm, tokenIsGone } from '../_shared/push.ts';

let accessToken: { value: string; expires: number } | null = null;

async function fcmAccessToken(): Promise<string> {
  if (accessToken && accessToken.expires > Date.now() + 60_000) return accessToken.value;
  const sa = JSON.parse(config.fcm.serviceAccountJson as string) as { client_email: string; private_key: string };
  const key = await importPKCS8(sa.private_key, 'RS256');
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(sa.client_email)
    .setSubject(sa.client_email)
    .setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);
  const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  }, 15_000);
  if (!res.ok) throw new Error(`google token exchange failed: ${res.status}`);
  const body = await res.json();
  accessToken = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return accessToken.value;
}

async function send(token: string, alarm: DueAlarm): Promise<'sent' | 'gone' | 'failed'> {
  const res = await fetchWithTimeout(
    `https://fcm.googleapis.com/v1/projects/${config.fcm.projectId}/messages:send`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${await fcmAccessToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(alarmMessage(token, alarm)),
    },
    15_000,
  );
  if (res.ok) {
    await res.body?.cancel();
    return 'sent';
  }
  const text = await res.text();
  if (tokenIsGone(res.status, text)) return 'gone';
  console.error('fcm send failed', res.status, text.slice(0, 200));
  return 'failed';
}

async function tick() {
  if (!config.pushConfigured) return { push: 'Firebase is not set up' };
  const db = serviceDb();
  const due = await db.rpc<DueAlarm[]>('worker_claim_alarms');
  const gone: string[] = [];
  const count = { claimed: due.length, sent: 0, failed: 0 };
  await Promise.all(due.flatMap((alarm) =>
    (alarm.tokens ?? []).map(async (token) => {
      const result = await send(token, alarm).catch((err) => {
        console.error('fcm send failed', (err as Error).message);
        return 'failed' as const;
      });
      if (result === 'gone') gone.push(token);
      else count[result]++;
    })
  ));
  if (gone.length) await db.rpc('worker_drop_tokens', { p_tokens: gone });
  return { push: { ...count, gone: gone.length } };
}

Deno.serve(async (req) => {
  try {
    if (new URL(req.url).pathname.endsWith('/health')) return json({ ok: true, version: VERSION });
    if (!(await hasCronSecret(req))) throw new HttpError(401, 'unauthorized', 'Not allowed.');
    await loadSecrets();
    return json({ ok: true, ...(await tick()) });
  } catch (err) {
    return errorResponse(err);
  }
});
