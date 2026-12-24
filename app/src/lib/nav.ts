// Ways around the app, for everything that is not a page itself.

import { router, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { type ComponentType, createElement, useCallback, useLayoutEffect } from 'react';

/**
 * Closes the page this is used on, back to where it was opened from; what a reminder opened goes
 * to Today. `router.back()` closes whatever is on top: while something was being saved, that can
 * be the page of a reminder tapped in the meantime.
 */
export function useGoBack(): () => void {
  const navigation = useNavigation();
  return useCallback(() => {
    const pages = navigation.getState();
    if (pages?.index) navigation.dispatch({ type: 'GO_BACK', target: pages.key });
    else router.replace('/today');
  }, [navigation]);
}

/**
 * For a page that takes what its link says as the start of its own state: another link starts it
 * anew. When the page is open already, the router goes back to it and only swaps the link, so a
 * new class for Friday would open with the day and title of the one before.
 */
export function anewForLink(Page: ComponentType): ComponentType {
  return function AnewForLink() {
    return createElement(Page, { key: JSON.stringify(useLocalSearchParams()) });
  };
}

/** The routers of the app's open windows, the newest last. */
const windows: ReturnType<typeof useRouter>[] = [];

/**
 * For the root layout: keeps the shared `router` working for as long as a window is open.
 *
 * Expo Router switches it off whenever a window closes, also when a newer one is open by then.
 * Android does it in that order when you leave with "back" and come straight back, and after
 * another text size, display size or language: every button that opens a page would be dead.
 * It can also happen while the newer one is still being built: this runs before the first
 * effects of its pages, which may already want to go somewhere.
 *
 * Its `canGoBack()`, `canDismiss()` and `setParams()` stay dead in a window that was opened again
 * after "back" (seen on Android 11 and 14: no way back was found from a page with two behind it).
 * Pages use `useGoBack()` and `useNavigation()`, which ask the page itself.
 */
export function useWindow(): void {
  const own = useRouter();
  useLayoutEffect(() => {
    windows.push(own);
    Object.assign(router, own);
    return () => {
      windows.splice(windows.indexOf(own), 1);
      // once all of the closing window has let go
      queueMicrotask(() => {
        const newest = windows.at(-1);
        if (newest) Object.assign(router, newest);
      });
    };
  }, [own]);
}
