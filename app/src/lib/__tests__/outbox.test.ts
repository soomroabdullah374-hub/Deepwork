import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { PendingAction } from '../actions';

jest.mock('../saved', () => {
  const store = new Map<string, string>();
  return {
    store,
    readSaved: (name: string) => (store.has(name) ? JSON.parse(store.get(name)!) : null),
    writeSaved: (name: string, value: unknown) => {
      store.set(name, JSON.stringify(value));
    },
  };
});
jest.mock('../api', () => ({ api: { blockAction: jest.fn() } }));
jest.mock('../http', () => ({ ...jest.requireActual<typeof import('../http')>('../http') }));

const action = (id: string, at: number, extra: Partial<PendingAction> = {}): PendingAction => ({ id, block_id: `b-${id}`, action: 'skip', body: {}, at, ...extra });

// a fresh copy, as after the app was closed; the files stay unless told otherwise
function load(files?: Map<string, string>) {
  jest.resetModules();
  const saved: { store: Map<string, string> } = require('../saved');
  files?.forEach((v, k) => saved.store.set(k, v));
  const outbox: typeof import('../outbox') = require('../outbox');
  const { api }: typeof import('../api') = require('../api');
  const { ApiError }: typeof import('../http') = require('../http');
  const send = jest.mocked(api.blockAction);
  return { saved, outbox, send, ApiError, sent: () => send.mock.calls.map((c) => c[0]) };
}

describe('changes on their way to the server', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sends them in order, with the time they were made', async () => {
    const { outbox, send, sent } = load();
    outbox.enqueue([action('b', 2_000_000), action('a', 1_000_000, { action: 'snooze', body: { minutes: 10 } })]);
    await expect(outbox.flush()).resolves.toEqual([]);
    expect(sent()).toEqual(['b-a', 'b-b']);
    expect(send.mock.calls[0]).toEqual(['b-a', 'snooze', { minutes: 10, at: '1970-01-01T00:16:40.000Z', key: 'a' }]);
    expect(outbox.pending()).toEqual([]);
  });

  it('keeps them without internet, also when the app closes', async () => {
    const first = load();
    first.outbox.enqueue([action('a', 1), action('b', 2)]);
    first.send.mockRejectedValue(new first.ApiError(0, 'offline', 'no internet'));
    await expect(first.outbox.flush()).rejects.toMatchObject({ code: 'offline' });
    expect(first.send).toHaveBeenCalledTimes(1);

    const second = load(first.saved.store);
    second.send.mockResolvedValue({} as never);
    expect(second.outbox.pending().map((a) => a.id)).toEqual(['a', 'b']);
    await second.outbox.flush();
    expect(second.sent()).toEqual(['b-a', 'b-b']);
    expect(second.outbox.pending()).toEqual([]);
  });

  it('hands back what the server refuses and goes on', async () => {
    const { outbox, send, sent, ApiError } = load();
    outbox.enqueue([action('a', 1), action('b', 2)]);
    send.mockRejectedValueOnce(new ApiError(409, 'clash', 'That time is taken.')).mockResolvedValue({} as never);
    const refused = await outbox.flush();
    expect(refused).toMatchObject([{ action: { id: 'a' }, error: { code: 'clash' } }]);
    expect(sent()).toEqual(['b-a', 'b-b']);
  });

  it('takes the same button press once', async () => {
    const { outbox, sent } = load();
    expect(outbox.enqueue([action('a', 1)])).toHaveLength(1);
    expect(outbox.enqueue([action('a', 1)])).toHaveLength(0);
    await outbox.flush();
    expect(outbox.enqueue([action('a', 1)])).toHaveLength(0);
    await outbox.flush();
    expect(sent()).toEqual(['b-a']);
  });

  it('shares one sending, and still sends what is added meanwhile', async () => {
    const { outbox, send, sent } = load();
    let release: (v: never) => void = () => undefined;
    send.mockImplementationOnce(() => new Promise((resolve) => (release = resolve))).mockResolvedValue({} as never);
    outbox.enqueue([action('a', 1)]);
    const first = outbox.flush();
    outbox.enqueue([action('b', 2)]);
    const second = outbox.flush();
    release({} as never);
    await Promise.all([first, second]);
    expect(sent()).toEqual(['b-a', 'b-b']);
    // and the next one gets a sending of its own
    outbox.enqueue([action('c', 3)]);
    await outbox.flush();
    expect(sent()).toEqual(['b-a', 'b-b', 'b-c']);
  });

  it('gives up on one the server keeps failing on, so the others get through', async () => {
    const { outbox, send, sent, ApiError } = load();
    outbox.enqueue([action('bad', 1), action('good', 2)]);
    send.mockImplementation(async (id) => {
      if (id === 'b-bad') throw new ApiError(500, 'error', 'oops');
      return {} as never;
    });
    for (let i = 0; i < 4; i++) await expect(outbox.flush()).rejects.toMatchObject({ status: 500 });
    await expect(outbox.flush()).resolves.toMatchObject([{ action: { id: 'bad' } }]);
    expect(sent().at(-1)).toBe('b-good');
    expect(outbox.pending()).toEqual([]);
  });
});
