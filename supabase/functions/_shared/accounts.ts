// Accounts, kept in this project's Supabase Auth and reached only through the API.
//
// The app has no sign-in page: each phone makes an account of its own, with a random address
// (`phone-<hex>@deepwork.invalid`, which can never receive mail) and a random password it
// keeps in secure storage. It gets back two things:
//   - `session`: the refresh token, used only to get fresh access tokens and to sign out;
//   - `jwt`: the one-hour access token for every API call.
// Nothing is stored here.

import { config } from './env.ts';
import { fetchWithTimeout, HttpError } from './http.ts';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthResult {
  session: string;
  jwt: string;
  user: AuthUser;
}

/** An address a phone made up for itself. */
export const DEVICE_ADDRESS = /^phone-[0-9a-f]{8,64}@deepwork\.invalid$/;

interface AuthBody {
  access_token?: string;
  refresh_token?: string;
  user?: { id?: string; email?: string; user_metadata?: { name?: string } };
  error_code?: string;
  code?: string | number;
  error?: string;
  error_description?: string;
  msg?: string;
  message?: string;
}

interface Call {
  status: number;
  ok: boolean;
  body: AuthBody;
}

async function call(path: string, body: unknown, key: string | undefined, token = key): Promise<Call> {
  if (!config.supabaseUrl || !key) throw new HttpError(503, 'auth_failed', 'Sign-in is not set up on the server.');
  const res = await fetchWithTimeout(`${config.supabaseUrl}/auth/v1${path}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  }, 20_000);
  const text = await res.text();
  let data: AuthBody = {};
  try {
    data = text ? (JSON.parse(text) as AuthBody) : {};
  } catch {
    data = {};
  }
  return { status: res.status, ok: res.ok, body: data };
}

const codeOf = (c: Call) => String(c.body.error_code ?? c.body.code ?? c.body.error ?? '').toLowerCase();

function authError(c: Call): HttpError {
  const code = codeOf(c);
  const message = String(c.body.msg ?? c.body.message ?? c.body.error_description ?? '');
  if (c.status === 429) return new HttpError(429, 'rate_limited', 'Too many tries. Wait a minute and try again.');
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(message)) {
    return new HttpError(401, 'invalid_credentials', 'That email and password do not match.');
  }
  if (code === 'email_exists' || code === 'user_already_exists' || /already (been )?registered/i.test(message)) {
    return new HttpError(409, 'account_exists', 'An account with that email already exists. Sign in instead.');
  }
  if (code === 'weak_password') return new HttpError(400, 'weak_password', 'Use at least 8 characters.');
  if (code === 'email_address_invalid' || code === 'validation_failed') {
    return new HttpError(400, 'invalid_email', 'That email address does not look right.');
  }
  console.error('auth error', c.status, code, message.slice(0, 200));
  return new HttpError(502, 'auth_failed', 'Sign-in is not available right now. Please try again.');
}

function toResult(c: Call): AuthResult {
  const { access_token: jwt, refresh_token: session, user } = c.body;
  if (!jwt || !session || !user?.id) throw authError(c);
  return { session, jwt, user: { id: user.id, email: user.email ?? '', name: user.user_metadata?.name ?? '' } };
}

async function createAccount(email: string, password: string, name: string): Promise<Call> {
  return await call(
    '/admin/users',
    { email, password, email_confirm: true, user_metadata: name ? { name } : {} },
    config.supabaseServiceKey,
  );
}

const passwordGrant = (email: string, password: string) =>
  call('/token?grant_type=password', { email, password }, config.supabaseAnonKey);

export async function signUp(email: string, password: string, name: string): Promise<AuthResult> {
  const made = await createAccount(email, password, name);
  if (!made.ok) throw authError(made);
  const got = await passwordGrant(email, password);
  if (!got.ok) throw authError(got);
  return toResult(got);
}

/**
 * Sign in. A phone whose account isn't here (it was made before the data moved to this
 * project, or the account was removed) gets it made again with the same address and
 * password, so the app simply carries on.
 */
export async function signIn(email: string, password: string): Promise<AuthResult> {
  const got = await passwordGrant(email, password);
  if (got.ok) return toResult(got);
  const err = authError(got);
  if (err.code !== 'invalid_credentials' || !DEVICE_ADDRESS.test(email) || password.length < 32) throw err;
  const made = await createAccount(email, password, '');
  if (!made.ok) throw codeOf(made) === 'email_exists' ? err : authError(made);
  const again = await passwordGrant(email, password);
  if (!again.ok) throw authError(again);
  return toResult(again);
}

/** Exchange the session for a fresh access token (and the session's next value). */
export async function refreshSession(session: string): Promise<AuthResult> {
  const got = await call('/token?grant_type=refresh_token', { refresh_token: session }, config.supabaseAnonKey);
  if (got.ok) return toResult(got);
  if (got.status >= 400 && got.status < 500 && got.status !== 429) {
    throw new HttpError(401, 'signed_out', 'Your session has ended. Please sign in again.');
  }
  throw authError(got);
}

export async function signOut(session: string): Promise<void> {
  try {
    const { jwt } = await refreshSession(session);
    await call('/logout?scope=local', {}, config.supabaseAnonKey, jwt);
  } catch {
    // already signed out, or the server is away: nothing else to do
  }
}
