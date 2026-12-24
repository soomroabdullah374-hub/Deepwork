import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { ExpoRoot, router, Stack, useLocalSearchParams, usePathname } from 'expo-router';
import { act, useEffect, useState } from 'react';
import { Text } from 'react-native';
import { createRoot, type Root } from 'test-renderer';
import * as nativeIntent from '../../app/+native-intent';
import Start from '../../app/index';
import { anewForLink, useGoBack, useWindow } from '../nav';

// the router lets go in the same phase as on a phone
jest.mock('expo-router/build/react-navigation/core/useClientLayoutEffect', () => ({ useClientLayoutEffect: jest.requireActual<typeof import('react')>('react').useLayoutEffect }));

// on a phone nothing of a window is built before Android has told how wide its edges are
const mockEdges = { known: true, tell: (): void => undefined };
jest.mock('expo-router/build/SafeAreaProvider', () => {
  const { createElement, useState } = jest.requireActual<typeof import('react')>('react');
  const { SafeAreaProvider } = jest.requireActual<typeof import('react-native-safe-area-context')>('react-native-safe-area-context');
  return {
    SafeAreaProvider: function MockEdges(props: object) {
      const [known, setKnown] = useState(mockEdges.known);
      if (!known) mockEdges.tell = () => setKnown(true);
      return known ? createElement(SafeAreaProvider, props) : null;
    },
  };
});

// which page the phone was asked for last (Opening in DeepworkPackage.kt)
const mockOpenedAt = jest.fn(async (): Promise<string | null> => null);
jest.mock('../../../modules/deepwork-call', () => ({ phoneAvailable: true, openedAt: () => mockOpenedAt() }));

// this phone has its account
jest.mock('../auth', () => ({ useAuth: () => ({ status: 'signed_in' }), startAccount: jest.fn() }));

// links that arrive while the app is open
const mockLinks = new Set<(event: { url: string }) => void>();
jest.mock('expo-linking', () => ({
  ...jest.requireActual<typeof import('expo-linking')>('expo-linking'),
  addEventListener: (_type: 'url', listener: (event: { url: string }) => void) => {
    mockLinks.add(listener);
    return { remove: () => mockLinks.delete(listener) };
  },
}));

// Android can open a new window of the app before the old one is all gone: leaving with "back" and
// coming straight back, or another text size chosen in the phone's settings.

/** The "back" of every page that is open, by its id. */
const back: Record<string, () => void> = {};

function Page() {
  const { id = '' } = useLocalSearchParams<{ id?: string }>();
  const goBack = useGoBack();
  useEffect(() => {
    back[id] = goBack;
  }, [id, goBack]);
  return <Text>{usePathname()}</Text>;
}

/** Like the forms: what the link says is where it begins. */
const Form = anewForLink(function Form() {
  const { date = '' } = useLocalSearchParams<{ date?: string }>();
  const [day, setDay] = useState(date);
  const goBack = useGoBack();
  useEffect(() => {
    back.form = goBack;
    pick = setDay;
  }, [goBack]);
  return <Text>{`/form ${day}`}</Text>;
});
let pick = (_day: string): void => undefined;

function Layout() {
  useWindow();
  return <Stack />;
}

const pages: Record<string, unknown> = {
  './_layout.tsx': { default: Layout },
  './index.tsx': { default: Page },
  './today.tsx': { default: Page },
  './item/[id].tsx': { default: Page },
  './form.tsx': { default: Form },
  './+native-intent.tsx': nativeIntent,
};
type Pages = typeof pages;
const contextOf = (all: Pages) => Object.assign((id: string) => all[id], { keys: () => Object.keys(all), resolve: (id: string) => id, id: '0' });
const context = contextOf(pages);
/** With the page a start from the icon really comes past. */
const real = contextOf({ ...pages, './index.tsx': { default: Start } });

const open: Root[] = [];

/** `first`: the link this window was built with, which is all that Android itself still tells. */
async function openWindow(asked: Promise<string | null> = Promise.resolve('deepwork://today'), first = '/today', app = context): Promise<Root> {
  mockOpenedAt.mockReturnValueOnce(asked);
  const window = createRoot();
  open.push(window);
  await act(async () => window.render(<ExpoRoot context={app} location={first} />));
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
    await act(async () => back['1']());
    expect(page(window)).toBe('/today');
  });

  it('closes the page that was saved, not the one a reminder has opened over it meanwhile', async () => {
    const window = await openWindow();
    await act(async () => router.push('/item/form'));
    await act(async () => router.navigate('/item/tapped'));
    await act(async () => back.form());
    expect(page(window)).toBe('/item/tapped');
    await act(async () => back.tapped());
    expect(page(window)).toBe('/today');
  });

  it('leads to Today when there is nothing to go back to', async () => {
    const window = await openWindow(Promise.resolve('deepwork://item/only'));
    expect(page(window)).toBe('/item/only');
    await act(async () => back.only());
    expect(page(window)).toBe('/today');
  });

  it('goes on in the new window when the old one closes late', async () => {
    const old = await openWindow();
    const now = await openWindow();
    await closeWindow(old);
    await act(async () => router.push('/item/2'));
    expect(page(now)).toBe('/item/2');
    await act(async () => back['2']());
    expect(page(now)).toBe('/today');
  });

  it('starts anew after the last window has closed', async () => {
    await closeWindow(await openWindow());
    const now = await openWindow();
    await act(async () => router.push('/item/3'));
    expect(page(now)).toBe('/item/3');
  });
});

describe('a start from the icon', () => {
  it('leads to Today', async () => {
    expect(page(await openWindow(Promise.resolve(null), '/', real))).toBe('/today');
  });

  it('leads to Today when the window before it closes while the new one is being built', async () => {
    const old = await openWindow();
    mockEdges.known = false;
    const now = await openWindow(Promise.resolve(null), '/', real);
    mockEdges.known = true;
    await closeWindow(old);
    await act(async () => mockEdges.tell());
    expect(page(now)).toBe('/today');
    await act(async () => router.push('/item/4'));
    expect(page(now)).toBe('/item/4');
  });
});

describe('a link to a form that is open already', () => {
  const link = async (url: string) => await act(async () => mockLinks.forEach((arrived) => arrived({ url })));

  it('starts it anew, and does not put a second one over it', async () => {
    const window = await openWindow();
    await link('deepwork://form?date=2026-12-24');
    expect(page(window)).toBe('/form 2026-12-24');
    await act(async () => pick('2026-12-31'));
    await link('deepwork://form?date=2026-12-25');
    expect(page(window)).toBe('/form 2026-12-25');
    await act(async () => back.form());
    expect(page(window)).toBe('/today');
  });

  it('keeps what they have chosen when it is the same link', async () => {
    const window = await openWindow();
    await link('deepwork://form?date=2026-12-24');
    await act(async () => pick('2026-12-31'));
    await link('deepwork://form?date=2026-12-24');
    expect(page(window)).toBe('/form 2026-12-31');
  });
});

describe('the page the app opens on', () => {
  const asked = (link: string | null) => openWindow(Promise.resolve(link), '/item/old');

  it('is the one of the note that was tapped, not the first one this window ever showed', async () => {
    expect(page(await asked('deepwork://item/new'))).toBe('/item/new');
    expect(page(await asked('deepwork://item/new?start=1'))).toBe('/item/new');
  });

  it('is the start for the icon and the recent apps', async () => {
    expect(page(await asked(null))).toBe('/');
  });

  it('waits until the phone knows', async () => {
    let tell = (_link: string | null): void => undefined;
    const window = await openWindow(new Promise((resolve) => (tell = resolve)), '/item/old');
    expect(page(window)).toBeUndefined();
    await act(async () => tell('deepwork://item/new'));
    expect(page(window)).toBe('/item/new');
  });

  it('is what Android says when the phone cannot tell', async () => {
    expect(page(await openWindow(Promise.reject(new Error('gone')), '/item/old'))).toBe('/item/old');
  });
});
