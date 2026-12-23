// The hooks around the one cached app state that every screen reads.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from './api';
import { STATE_KEY } from './cache';
import { pending } from './outbox';
import { fetchState } from './sync';
import { addDays, localToUtc } from './time';
import type { AppState } from './types';

export { queryClient, STATE_KEY } from './cache';

export function useAppState(enabled = true) {
  return useQuery({
    queryKey: STATE_KEY,
    queryFn: fetchState,
    // without internet, or with changes still to send, it tries again soon
    refetchInterval: (q) => (q.state.status === 'error' || q.state.fetchFailureCount > 0 || pending().length ? 20_000 : 5 * 60_000),
    enabled,
  });
}

let lastState: AppState | null = null;

/**
 * The state once loaded. Screens live below the loading gate in (app)/_layout, and the
 * last good copy covers the moment the cache is cleared after "Delete all my data".
 */
export function useLoadedState(): AppState {
  const { data } = useAppState();
  if (data) lastState = data;
  if (!lastState) throw new Error('state not loaded');
  return lastState;
}

/** A week outside the two that are saved on the phone (its Monday); needs internet. */
export function useWeek(monday: string, tz: string, enabled: boolean) {
  return useQuery({
    queryKey: ['blocks', monday],
    enabled,
    queryFn: () => api.blocks(localToUtc(monday, tz), localToUtc(addDays(monday, 7), tz)),
  });
}

/** A mutation that refreshes the app state when it succeeds. */
export function useChange<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: STATE_KEY }),
  });
}

/** Re-render every minute (the "now" line, countdowns). */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
