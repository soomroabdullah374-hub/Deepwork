import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { ExpoRoot, router, Stack, usePathname } from 'expo-router';
import { act } from 'react';
import { Text } from 'react-native';
import { createRoot, type Root } from 'test-renderer';
import { goBack, useWindow } from '../nav';

// the router lets go in the same phase as on a phone
jest.mock('expo-router/build/react-navigation/core/useClientLayoutEffect', () => ({ useClientLayoutEffect: jest.requireActual<typeof import('react')>('react').useLayoutEffect }));

// Android can open a new window of the app before the old one is all gone: leaving with "back" and
// coming straight back, or another text size chosen in the phone's settings.

function Page() {
  return <Text>{usePathname()}</Text>;
}

function Layout() {
  useWindow();
  return <Stack />;
}

const pages: Record<string, { default: () => React.ReactNode }> = {
  './_layout.tsx': { default: Layout },
  './index.tsx': { default: Page },
  './today.tsx': { default: Page },
  './item/[id].tsx': { default: Page },
};
const context = Object.assign((id: string) => pages[id], { keys: () => Object.keys(pages), resolve: (id: string) => id, id: '0' });

const open: Root[] = [];

async function openWindow(at = '/today'): Promise<Root> {
  const window = createRoot();
  open.push(window);
  await act(async () => window.render(<ExpoRoot context={context} location={at} />));
  return window;
}

async function closeWindow(window: Root): Promise<void> {
  open.splice(open.indexOf(window), 1);
  await act(async () => window.unmount());
}

/** The page on top. */
const page = (window: Root): string | undefined => {
  const texts = window.container.queryAll((x) => x.type === 'Text' && String(x.children[0]).startsWith('/'));
  return texts.at(-1)?.children[0] as string | undefined;
};

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // the router warns about the second window, which is what this is about
  const error = console.error;
  jest.spyOn(console, 'error').mockImplementation((...said) => {
    if (!/multiple (places|navigation containers)/.test(String(said[0]))) error(...said);
  });
});

afterEach(async () => {
  for (const window of [...open]) await closeWindow(window);
});

describe('opening pages', () => {
  it('works in the only window', async () => {
    const window = await openWindow();
    await act(async () => router.push('/item/1'));
    expect(page(window)).toBe('/item/1');
    await act(async () => goBack());
    expect(page(window)).toBe('/today');
  });

  it('goes on in the new window when the old one closes late', async () => {
    const old = await openWindow();
    const now = await openWindow();
    await closeWindow(old);
    await act(async () => router.push('/item/2'));
    expect(page(now)).toBe('/item/2');
    expect(router.canGoBack()).toBe(true);
    await act(async () => goBack());
    expect(page(now)).toBe('/today');
  });

  it('starts anew after the last window has closed', async () => {
    await closeWindow(await openWindow());
    const now = await openWindow();
    await act(async () => router.push('/item/3'));
    expect(page(now)).toBe('/item/3');
  });
});
