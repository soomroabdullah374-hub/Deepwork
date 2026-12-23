// The page the app opens on. React Native only knows the first link its window was ever opened
// with: once Android has cleared the app out of memory and builds that window again, a tapped
// reminder, or the app's own icon, would come out on that old page. The phone knows which link
// came last.

import { openedAt, phoneAvailable } from '../../modules/deepwork-call';

export async function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): Promise<string> {
  if (!initial || !phoneAvailable) return path;
  try {
    return (await openedAt()) ?? '/';
  } catch {
    return path;
  }
}
