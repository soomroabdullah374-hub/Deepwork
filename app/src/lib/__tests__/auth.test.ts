import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('expo-crypto', () => {
  let seed = 0;
  return {
    getRandomBytes: (n: number) => {
      seed += 1;
      return Uint8Array.from({ length: n }, (_, i) => (i * 37 + seed * 11) & 255);
    },
  };
});

jest.mock('../storage', () => {
  const store = new Map<string, string>();
  return {
    store,
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: async (k: string) => {
      store.delete(k);
    },
  };
});

jest.mock('../http', () => ({ ...jest.requireActual<typeof import('../http')>('../http'), call: jest.fn() }));

type Storage = typeof import('../storage') & { store: Map<string, string> };

const CREDS = { email: 'phone-0123456789abcdef@deepwork.invalid', password: 'a'.repeat(48) };
const USER = { id: 'u0', email: CREDS.email, name: '' };

function token(): string {
  const payload = globalThis.btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 900 })).replace(/=+$/, '');
  return `header.${payload}.signature`;
}

const result = (n: number) => ({ session: `session-${n}`, jwt: token(), user: { ...USER, id: `u${n}` } });

// A fresh copy of the modules (and of the in-memory storage) for every test.
function load() {
  jest.resetModules();
  const http: typeof import('../http') = require('../http');
  const storage: Storage = require('../storage');
  const auth: typeof import('../auth') = require('../auth');
  const call = jest.mocked(http.call);
  const paths = () => call.mock.calls.map((c) => c[1]);
  return { http, storage, auth, call, paths };
}

describe("this phone's account", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('waits for the intro on first run, then creates the account without asking anything', async () => {
    const { auth, call, storage, paths } = load();
    await auth.bootstrap();
    expect(auth.getAuth().status).toBe('signed_out');
    expect(call).not.toHaveBeenCalled();

    call.mockResolvedValueOnce(result(1));
    await auth.startAccount();
    expect(paths()).toEqual(['/auth/sign-up']);
    const creds = JSON.parse(storage.store.get('deepwork.device')!);
    expect(creds.email).toMatch(/^phone-[0-9a-f]{16}@deepwork\.invalid$/);
    expect(creds.password).toMatch(/^[0-9a-f]{48}$/);
    expect(call.mock.calls[0][2]?.body).toEqual({ ...creds, name: '' });
    expect(auth.getAuth().status).toBe('signed_in');
    expect(storage.store.get('deepwork.session')).toBe('session-1');
  });

  it('is ready at once with a saved account, whatever the network does', async () => {
    const { auth, call, storage } = load();
    storage.store.set('deepwork.session', 'session-1');
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    storage.store.set('deepwork.user', JSON.stringify(USER));
    call.mockReturnValueOnce(new Promise(() => undefined)); // no answer, ever
    await auth.bootstrap();
    expect(auth.getAuth()).toEqual({ status: 'signed_in', user: USER });
  });

  it('starts only once, however many parts of the app ask for it', async () => {
    const { auth, call, storage } = load();
    storage.store.set('deepwork.session', 'session-1');
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    call.mockResolvedValue(result(2));
    await Promise.all([auth.bootstrap(), auth.bootstrap()]);
    await auth.getToken();
    await auth.bootstrap();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('refreshes the saved session on launch', async () => {
    const { auth, call, storage, paths } = load();
    storage.store.set('deepwork.session', 'session-1');
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    call.mockResolvedValueOnce(result(2));
    await auth.bootstrap();
    await auth.getToken();
    expect(paths()).toEqual(['/auth/token']);
    expect(call.mock.calls[0][2]?.body).toEqual({ session: 'session-1' });
    expect(auth.getAuth().status).toBe('signed_in');
    expect(storage.store.get('deepwork.session')).toBe('session-2');
  });

  it('signs in again with the same account when the session ran out', async () => {
    const { auth, call, http, storage, paths } = load();
    storage.store.set('deepwork.session', 'session-1');
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    call.mockRejectedValueOnce(new http.ApiError(401, 'signed_out', 'Your session has ended.'));
    call.mockResolvedValueOnce(result(3));
    await auth.bootstrap();
    await auth.getToken();
    expect(paths()).toEqual(['/auth/token', '/auth/sign-in']);
    expect(call.mock.calls[1][2]?.body).toEqual(CREDS);
    expect(storage.store.get('deepwork.device')).toBe(JSON.stringify(CREDS));
    expect(auth.getAuth().status).toBe('signed_in');
  });

  it('replaces an account that no longer exists', async () => {
    const { auth, call, http, storage, paths } = load();
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    call.mockRejectedValueOnce(new http.ApiError(401, 'invalid_credentials', 'Those do not match.'));
    call.mockResolvedValueOnce(result(4));
    storage.store.set('deepwork.user', JSON.stringify(USER));
    const reset = jest.fn<() => void>();
    auth.onAccountReset(reset);
    await auth.bootstrap();
    await auth.getToken();
    // what was saved for the old account must go
    expect(reset).toHaveBeenCalledTimes(1);
    expect(paths()).toEqual(['/auth/sign-in', '/auth/sign-up']);
    expect(JSON.parse(storage.store.get('deepwork.device')!).email).not.toBe(CREDS.email);
    expect(auth.getAuth().status).toBe('signed_in');
  });

  it('carries on with a new account when the phone has lost the password and the session ran out', async () => {
    const { auth, call, http, storage, paths } = load();
    storage.store.set('deepwork.session', 'session-1');
    call.mockRejectedValueOnce(new http.ApiError(401, 'signed_out', 'Your session has ended.')).mockResolvedValueOnce(result(4));
    await auth.bootstrap();
    await auth.getToken();
    expect(paths()).toEqual(['/auth/token', '/auth/sign-up']);
    expect(auth.getAuth().user?.id).toBe('u4');
    expect(storage.store.has('deepwork.device')).toBe(true);
  });

  it('keeps the account and the cached user when launched offline', async () => {
    const { auth, call, http, storage } = load();
    storage.store.set('deepwork.session', 'session-1');
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    storage.store.set('deepwork.user', JSON.stringify(USER));
    call.mockRejectedValueOnce(new http.ApiError(0, 'offline', "Can't reach DeepWork."));
    await auth.bootstrap();
    expect(call).toHaveBeenCalledTimes(1);
    expect(auth.getAuth()).toEqual({ status: 'signed_in', user: USER });
    expect(storage.store.get('deepwork.device')).toBe(JSON.stringify(CREDS));
  });

  it('reuses a fresh token and shares one refresh between callers', async () => {
    const { auth, call, storage, paths } = load();
    storage.store.set('deepwork.session', 'session-1');
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    call.mockResolvedValueOnce(result(5));
    await auth.bootstrap();
    const first = await auth.getToken();
    expect(await auth.getToken()).toBe(first);
    expect(call).toHaveBeenCalledTimes(1);

    call.mockResolvedValueOnce(result(6));
    const [a, b] = await Promise.all([auth.getToken(true), auth.getToken(true)]);
    expect(a).toBe(b);
    expect(paths()).toEqual(['/auth/token', '/auth/token']);
  });

  it('forgets everything after "Delete all my data", then starts a fresh account', async () => {
    const { auth, call, storage, paths } = load();
    storage.store.set('deepwork.session', 'session-1');
    storage.store.set('deepwork.device', JSON.stringify(CREDS));
    call.mockResolvedValueOnce(result(7));
    await auth.bootstrap();
    await auth.getToken();
    const reset = jest.fn<() => void>();
    auth.onAccountReset(reset);

    await auth.forgetAccount();
    expect(storage.store.size).toBe(0);
    expect(auth.getAuth()).toEqual({ status: 'signed_out', user: null });
    expect(reset).toHaveBeenCalledTimes(1);

    call.mockResolvedValueOnce(result(8));
    await auth.startAccount();
    expect(paths()).toEqual(['/auth/token', '/auth/sign-up']);
    expect(JSON.parse(storage.store.get('deepwork.device')!).email).not.toBe(CREDS.email);
  });

  describe('while "Delete all my data" is under way, and after it', () => {
    async function signedIn() {
      const m = load();
      m.storage.store.set('deepwork.session', 'session-1');
      m.storage.store.set('deepwork.device', JSON.stringify(CREDS));
      m.call.mockResolvedValueOnce(result(7));
      await m.auth.bootstrap();
      await m.auth.getToken();
      m.call.mockReset();
      const gone = () => new m.http.ApiError(401, 'unauthorized', 'Please sign in.');
      return { ...m, gone };
    }

    it('a request whose answer comes late makes no new account', async () => {
      const { auth, call, storage, paths, gone } = await signedIn();
      call.mockImplementation((async (_method: string, path: string) => {
        if (path === '/auth/sign-up') return result(8);
        throw gone();
      }) as never);
      await auth.forgetAccount();
      await expect(auth.getToken(true)).rejects.toThrow();
      await expect(auth.getToken()).rejects.toThrow();
      expect(paths()).toEqual([]);
      expect(auth.getAuth()).toEqual({ status: 'signed_out', user: null });
      expect(storage.store.size).toBe(0);
    });

    it('a sign-in that is on its way does not bring the account back', async () => {
      const { auth, call, storage, gone } = await signedIn();
      for (const path of ['/auth/token', '/auth/sign-in']) {
        storage.store.set('deepwork.device', JSON.stringify(CREDS));
        let arrive = (_: unknown): void => undefined;
        call.mockReset();
        call.mockImplementation((async (_method: string, to: string) => {
          if (to === path) return await new Promise((resolve) => (arrive = resolve));
          if (to === '/auth/sign-up') return result(9);
          throw gone();
        }) as never);
        const late = expect(auth.getToken(true)).rejects.toThrow();
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        await auth.forgetAccount();
        arrive(result(7));
        await late;
        expect(auth.getAuth()).toEqual({ status: 'signed_out', user: null });
        expect(storage.store.size).toBe(0);
      }
    });

    it('nothing signs in again before the server has answered', async () => {
      const { auth, call, storage, paths, gone } = await signedIn();
      call.mockImplementation((async (_method: string, path: string) => {
        if (path === '/auth/sign-in') return result(7); // it would make the account again
        throw gone();
      }) as never);
      await auth.deleteAccount(async () => {
        await expect(auth.getToken(true)).rejects.toThrow();
      });
      expect(paths()).toEqual(['/auth/token']);
      expect(auth.getAuth()).toEqual({ status: 'signed_out', user: null });
      expect(storage.store.size).toBe(0);

      call.mockReset();
      call.mockResolvedValueOnce(result(8));
      await Promise.all([auth.getToken().catch(() => undefined), auth.startAccount()]);
      expect(paths()).toEqual(['/auth/sign-up']);
      expect(auth.getAuth().status).toBe('signed_in');
    });

    it('keeps the account when the server could not delete it', async () => {
      const { auth, call, storage, http } = await signedIn();
      const offline = new http.ApiError(0, 'offline', "Can't reach DeepWork.");
      await expect(auth.deleteAccount(() => Promise.reject(offline))).rejects.toBe(offline);
      expect(auth.getAuth().status).toBe('signed_in');
      call.mockRejectedValueOnce(new http.ApiError(401, 'signed_out', 'Your session has ended.')).mockResolvedValueOnce(result(7));
      await auth.getToken(true);
      expect(storage.store.get('deepwork.device')).toBe(JSON.stringify(CREDS));
    });
  });
});
