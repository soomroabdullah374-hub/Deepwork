// Ways around the app, for everything that is not a page itself.

import { router, useNavigationContainerRef, useRouter } from 'expo-router';
import { useEffect } from 'react';

/** To where this was opened from; what a reminder opened goes to Today. */
export const goBack = (): void => (router.canGoBack() ? router.back() : router.replace('/today'));

type Shared = { router: ReturnType<typeof useRouter>; container: ReturnType<typeof useNavigationContainerRef>['current'] };

/** The app's open windows, the newest last. */
const windows: Shared[] = [];

/**
 * For the root layout: keeps the shared `router` working for as long as a window is open.
 *
 * Expo Router switches it off whenever a window closes, also when a newer one is open by then.
 * Android does it in that order when you leave with "back" and come straight back, and after
 * another text size, display size or language: every button that opens a page would be dead.
 */
export function useWindow(): void {
  const own = useRouter();
  const container = useNavigationContainerRef();
  useEffect(() => {
    const take = (window: Shared) => {
      Object.assign(router, window.router);
      container.current = window.container;
    };
    const window = { router: own, container: container.current };
    windows.push(window);
    take(window);
    return () => {
      windows.splice(windows.indexOf(window), 1);
      // once all of the closing window has let go
      queueMicrotask(() => {
        const newest = windows.at(-1);
        if (newest) take(newest);
      });
    };
  }, [own, container]);
}
