import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { api } from '../api';
import { getToken } from '../auth';
import { call } from '../http';

jest.mock('../auth', () => ({ getToken: jest.fn() }));
jest.mock('../http', () => ({ ...jest.requireActual<typeof import('../http')>('../http'), call: jest.fn() }));

const never = () => new Promise<never>(() => undefined);
const week = { title: 'Gym', weekdays: [2], start_time: '18:00', duration_min: 60 };

describe('looking for clashes while a form is filled in', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives up after 8 seconds on a dead line, so the form can be saved: the server checks again then', async () => {
    jest.useFakeTimers();
    jest.mocked(getToken).mockResolvedValue('token');
    jest.mocked(call).mockImplementation(never);
    const check = jest.fn();
    api.checkSlots(week).catch(check);
    await jest.advanceTimersByTimeAsync(7_900);
    expect(check).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(200);
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ code: 'offline' }));
  });

  it('also when it is the sign-in that hangs', async () => {
    jest.useFakeTimers();
    jest.mocked(getToken).mockImplementation(never);
    const check = jest.fn();
    api.checkSlots(week).catch(check);
    await jest.advanceTimersByTimeAsync(8_100);
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ code: 'offline' }));
  });

  it('passes on what the server found, or what it said', async () => {
    jest.mocked(getToken).mockResolvedValue('token');
    jest.mocked(call).mockResolvedValueOnce({ clashes: [] }).mockRejectedValueOnce(new Error('no'));
    await expect(api.checkSlots(week)).resolves.toEqual({ clashes: [] });
    await expect(api.checkSlots(week)).rejects.toThrow('no');
  });
});
