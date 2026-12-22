// The one cached app state every screen reads. lib/sync.ts fills it, lib/queries.ts has the hooks.

import { focusManager, QueryClient } from '@tanstack/react-query';
import { AppState as RNAppState } from 'react-native';
import { ApiError } from './http';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 24 * 60 * 60_000,
      retry: (count, err) => !(err instanceof ApiError && err.status > 0 && err.status < 500) && count < 2,
    },
    mutations: { retry: false },
  },
});

// Refetch when the app comes back to the foreground.
RNAppState.addEventListener('change', (s) => focusManager.setFocused(s === 'active'));

export const STATE_KEY = ['state'] as const;
