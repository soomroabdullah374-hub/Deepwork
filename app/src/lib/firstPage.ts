// The starting animation and the page behind it: the way into the app opens once there is
// something to see. Every page a start from the launcher can end on says when it is there.

import { useEffect, useSyncExternalStore } from 'react';

let pages = 0;
const listeners = new Set<() => void>();
const count = (by: 1 | -1) => {
  pages += by;
  for (const tell of listeners) tell();
};
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

/** Called by such a page. */
export function useFirstPage(): void {
  useEffect(() => {
    count(1);
    return () => count(-1);
  }, []);
}

/** Whether one of them is there. */
export const useFirstPageThere = (): boolean => useSyncExternalStore(subscribe, () => pages > 0);
