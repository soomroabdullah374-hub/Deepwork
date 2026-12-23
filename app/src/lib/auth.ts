// This phone's DeepWork account. There is no sign-in screen: the first time the app is
// used it creates a private account for the phone, with a random address and password
// kept in the phone's secure storage, and signs back in with them whenever the session
// runs out. The session lives in secure storage too; the one-hour JWT lives in memory and is
// refreshed through the API before it runs out. A saved account counts as signed in at once:
// the app opens and reminds without waiting for the network.

import * as Crypto from 'expo-crypto';
import { useSyncExternalStore } from 'react';
import { ApiError, call } from './http';
import { getItem, removeItem, setItem } from './storage';
import type { AuthResult, AuthUser } from './types';

const SESSION_KEY = 'deepwork.session';
const USER_KEY = 'deepwork.user';
const DEVICE_KEY = 'deepwork.device';

/** `signed_out`: no account on this phone yet (first run, or after deleting everything). */
export type AuthStatus = 'loading' | 'signed_out' | 'signed_in';
export interface AuthSnapshot {
  status: AuthStatus;
  user: AuthUser | null;
}

interface DeviceCredentials {
  email: string;
  password: string;
}

let session: string | null = null;
let jwt: { token: string; exp: number } | null = null;
let snapshot: AuthSnapshot = { status: 'loading', user: null };
/** How often the account was forgotten: what set out before that does not bring it back. */
let forgotten = 0;
/** It is being deleted: a sign-in now would make it again on the server. */
let ending = false;
const listeners = new Set<() => void>();
const resetHandlers = new Set<() => void | Promise<void>>();

function set(next: Partial<AuthSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((l) => l());
}

export function useAuth(): AuthSnapshot {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

export function getAuth(): AuthSnapshot {
  return snapshot;
}

/** Run when this phone's account is forgotten or replaced (what was saved for it must go). */
export function onAccountReset(handler: () => void | Promise<void>): () => void {
  resetHandlers.add(handler);
  return () => resetHandlers.delete(handler);
}

function decodeExp(token: string): number {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(globalThis.atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '=')));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : Date.now() + 10 * 60_000;
  } catch {
    return Date.now() + 10 * 60_000;
  }
}

const reset = async () => {
  for (const h of resetHandlers) await Promise.resolve(h()).catch(() => undefined);
};

const noAccount = () => new ApiError(401, 'signed_out', 'There is no account on this phone yet.');

/** Stops what set out for an account that was forgotten meanwhile. */
function stillFor(since: number) {
  if (since !== forgotten) throw noAccount();
}

let saving: Promise<void> = Promise.resolve();

function save(result: AuthResult, since: number): Promise<void> {
  saving = (async () => {
    stillFor(since);
    const replaced = snapshot.user !== null && snapshot.user.id !== result.user.id;
    // A phone that can't write these down signs in again next time; that is no reason to stop now.
    await setItem(SESSION_KEY, result.session).catch(() => undefined);
    await setItem(USER_KEY, JSON.stringify(result.user)).catch(() => undefined);
    stillFor(since);
    session = result.session;
    jwt = { token: result.jwt, exp: decodeExp(result.jwt) };
    if (replaced) await reset();
    stillFor(since);
    set({ status: 'signed_in', user: result.user });
  })();
  return saving;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function loadCredentials(): Promise<DeviceCredentials | null> {
  const raw = await getItem(DEVICE_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as Partial<DeviceCredentials>;
    return typeof c.email === 'string' && typeof c.password === 'string' ? { email: c.email, password: c.password } : null;
  } catch {
    return null;
  }
}

/** What the server gives for these, or null when it does not know them (any more). */
async function signInWith(path: string, body: unknown): Promise<AuthResult | null> {
  try {
    return await call<AuthResult>('POST', path, { body });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err; // offline or a busy server: keep what there is and try again later
  }
}

/** Sign in with this phone's account. Only `create` makes the first one; one that has lost its password is replaced. */
async function signInDevice(create: boolean, since: number): Promise<string> {
  const existing = await loadCredentials();
  stillFor(since);
  if (ending || (!existing && !create && snapshot.status !== 'signed_in')) throw noAccount();
  if (existing) {
    const result = await signInWith('/auth/sign-in', existing);
    if (result) {
      await save(result, since);
      return result.jwt;
    }
    stillFor(since); // an account that no longer exists is replaced, one that was deleted here is not
  }
  // `.invalid` is reserved: the address can never receive mail.
  const fresh: DeviceCredentials = {
    email: `phone-${hex(Crypto.getRandomBytes(8))}@deepwork.invalid`,
    password: hex(Crypto.getRandomBytes(24)),
  };
  await setItem(DEVICE_KEY, JSON.stringify(fresh));
  const result = await call<AuthResult>('POST', '/auth/sign-up', { body: { ...fresh, name: '' } });
  await save(result, since);
  return result.jwt;
}

let refreshing: Promise<string> | null = null;

async function refresh(create = false): Promise<string> {
  if (!refreshing) {
    const current = session;
    const since = forgotten;
    const mine: Promise<string> = (async () => {
      const result = current && (await signInWith('/auth/token', { session: current }));
      if (result) {
        await save(result, since);
        return result.jwt;
      }
      stillFor(since);
      return await signInDevice(create, since); // the session ran out
    })().finally(() => {
      if (refreshing === mine) refreshing = null;
    });
    refreshing = mine;
  }
  return refreshing;
}

/** A JWT valid for at least another minute. */
export async function getToken(force = false): Promise<string> {
  if (!force && jwt && jwt.exp - Date.now() > 60_000) return jwt.token;
  return refresh();
}

let starting: Promise<void> | null = null;

/** Restore this phone's account on launch, once. The network is used in the background. */
export function bootstrap(): Promise<void> {
  starting ??= (async () => {
    session = await getItem(SESSION_KEY).catch(() => null);
    let user: AuthUser | null = null;
    try {
      user = JSON.parse((await getItem(USER_KEY).catch(() => null)) ?? 'null') as AuthUser | null;
    } catch {
      user = null;
    }
    if (!session && !(await loadCredentials())) {
      set({ status: 'signed_out', user: null });
      return;
    }
    set({ status: 'signed_in', user });
    refresh().catch(() => undefined);
  })();
  return starting;
}

/** First run (or after deleting everything): create this phone's account and sign in. */
export async function startAccount(): Promise<void> {
  await refreshing?.catch(() => undefined); // one that may not make an account
  if (snapshot.status === 'signed_in' && session) return;
  await refresh(true);
}

/** Deletes everything on the server with `send`, then forgets this phone's account. */
export async function deleteAccount(send: () => Promise<unknown>): Promise<void> {
  await getToken(); // the request needs one, and from now on there is no signing in again
  ending = true;
  try {
    await send();
    await forgetAccount();
  } finally {
    ending = false;
  }
}

/** After everything was deleted on the server: forget this phone's account too. */
export async function forgetAccount() {
  forgotten += 1;
  session = null;
  jwt = null;
  refreshing = null;
  await saving.catch(() => undefined);
  await removeItem(DEVICE_KEY).catch(() => undefined);
  await removeItem(SESSION_KEY).catch(() => undefined);
  await removeItem(USER_KEY).catch(() => undefined);
  set({ status: 'signed_out', user: null });
  await reset();
}
