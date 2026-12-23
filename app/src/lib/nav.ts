// Ways around the app, for everything that is not a page itself.

import { router, useNavigation, useNavigationContainerRef, useRouter } from 'expo-router';
import { useCallback, useEffect } from 'react';

/**
 * Closes the page this is used on, back to where it was opened from; what a reminder opened goes
 * to Today. `router.back()` closes whatever is on top: while something was being saved, that can
 * be the page of a reminder tapped in the meantime.
 */
export function useGoBack(): () => void {
  const navigation = useNavigation();
  const shared = useNavigationContainerRef();
  return useCallback(() => {
    const pages = navigation.getState();
    // TEMPORARY: what the shared reference says at this moment
    const newest = windows.at(-1);
    console.warn(
      `[nav] ${new Date().toISOString().slice(11, 23)} back: shared ${router.canGoBack()}, own ${pages?.index} of ${pages?.routes.map((r) => r.name).join('>')}, windows ${windows.length}, ` +
        `reference ${shared.current == null ? 'none' : windows.map((w) => (w.container === shared.current ? 'x' : '.')).join('')}, newest had ${newest?.container ? 'one' : 'none'}, ` +
        `its root ${JSON.stringify((shared.current?.getRootState() as { routes?: { name: string }[] } | undefined)?.routes?.map((r) => r.name))}`,
    );
    if (pages?.index) navigation.dispatch({ type: 'GO_BACK', target: pages.key });
    else router.replace('/today');
  }, [navigation, shared]);
}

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
    console.warn(`[nav] ${new Date().toISOString().slice(11, 23)} window open, now ${windows.length}, reference ${container.current == null ? 'none' : 'there'}`); // TEMPORARY
    return () => {
      windows.splice(windows.indexOf(window), 1);
      console.warn(`[nav] ${new Date().toISOString().slice(11, 23)} window closed, now ${windows.length}, reference ${container.current == null ? 'none' : 'there'}`); // TEMPORARY
      // once all of the closing window has let go
      queueMicrotask(() => {
        const newest = windows.at(-1);
        if (newest) take(newest);
      });
    };
  }, [own, container]);
}
