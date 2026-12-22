// Verifies the Supabase Auth access token the app sends on every request. The keys come from
// the project's own JWKS and are cached by jose for the life of the isolate.

import { createRemoteJWKSet, errors, type JWTPayload, jwtVerify } from 'npm:jose@5.9.6';
import { config } from './env.ts';
import { HttpError } from './http.ts';

const issuer = `${config.supabaseUrl ?? 'http://localhost'}/auth/v1`;
const newKeySet = () =>
  createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
    cacheMaxAge: 10 * 60_000,
    cooldownDuration: 0,
    timeoutDuration: 8_000,
  });
let jwks = newKeySet();

export interface AuthUser {
  id: string;
  email?: string;
  name?: string;
  /** The raw token, forwarded to the database so row-level security sees the same user. */
  token: string;
}

async function verify(token: string): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, jwks, {
    issuer,
    audience: 'authenticated',
    algorithms: ['ES256', 'RS256', 'EdDSA'],
    clockTolerance: 30,
  });
  return payload;
}

// Errors that say something about the token itself; anything else (fetching or reading
// the key set) is worth one more try with a fresh key set.
const TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWSSignatureVerificationFailed,
  errors.JWSInvalid,
  errors.JWTInvalid,
  errors.JOSEAlgNotAllowed,
];

const signInAgain = () => new HttpError(401, 'unauthorized', 'Your session has expired. Please sign in again.');

export async function requireUser(req: Request): Promise<AuthUser> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) throw new HttpError(401, 'unauthorized', 'Please sign in.');
  const token = match[1];
  let payload: JWTPayload;
  try {
    try {
      payload = await verify(token);
    } catch (err) {
      if (TOKEN_ERRORS.some((E) => err instanceof E)) throw err;
      console.warn('jwt verify retry', (err as { code?: string }).code ?? (err as Error).name, (err as Error).message);
      jwks = newKeySet();
      payload = await verify(token);
    }
  } catch (err) {
    console.warn('jwt rejected', (err as { code?: string }).code ?? (err as Error).name, (err as Error).message);
    throw signInAgain();
  }
  if (!payload.sub || payload.role !== 'authenticated') {
    console.warn('jwt rejected', 'claims', JSON.stringify({ role: payload.role, sub: Boolean(payload.sub) }));
    throw signInAgain();
  }
  const meta = (payload.user_metadata ?? {}) as { name?: unknown };
  return {
    id: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    name: typeof meta.name === 'string' ? meta.name : undefined,
    token,
  };
}
