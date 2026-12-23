#!/usr/bin/env python3
"""Uses DeepWork on a virtual phone the way a person does, and checks what it promises.

    python3 scripts/phone/run.py --apk deepwork.apk --out out [--only test_call,screens]

It talks to the real server, with an account the app makes for itself. The last part deletes
that account through the app's own settings. Pictures and logs land in the output folder.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import traceback
from collections.abc import Callable
from pathlib import Path

from phone import APP, Failed, Phone, adb, sh, until

p: Phone
PARTS: list[tuple[str, str, Callable[[], None]]] = []
RESULTS: list[dict] = []
CALL_SCREEN = 'CallActivity'


def part(title: str):
    def add(fn: Callable[[], None]):
        PARTS.append((fn.__name__, title, fn))
        return fn

    return add


def check(ok: object, what: str) -> bool:
    RESULTS[-1]['checks'].append({'ok': bool(ok), 'what': what})
    print(f"  {'ok ' if ok else 'NO '} {what}", flush=True)
    return bool(ok)


def say(text: str) -> None:
    print(f'      {text}', flush=True)


# ----- steps used more than once -------------------------------------------------------------


def system_button(*names: str, timeout: float = 8) -> bool:
    """Answers a question Android itself asks."""
    want = [n.lower() for n in names]

    def look():
        return next((n for n in p.nodes() if n.app not in (APP, 'com.android.systemui') and n.clickable and n.text.lower() in want), None)

    node = until(look, timeout, 0.4)
    if not node:
        return False
    p.tap_at(*node.middle)
    time.sleep(1)
    return True


def allow_all() -> None:
    """Goes through the phone setup, step by step, as it asks."""
    for turn in range(8):
        for _ in range(3):
            p.swipe(-0.6)
        try:
            node = p.scroll_to(re.compile(r'^(Allow|Open the page)$'), tries=4)
        except Failed:
            return
        p.tap_at(*node.middle)
        time.sleep(1.5)
        asked = p.words(160)
        answered = system_button('Allow', 'While using the app', 'Allow all the time')
        p.shot(f'setup-step-{turn + 1}')
        say(f'{node}: {asked!r} -> {"allowed" if answered else "nothing to answer"}')
        if not answered:
            if APP not in p.front():
                p.back()
            return


def ring(since: float, timeout: float, what: str = r'\brang\b') -> float:
    """Waits for a call and returns when it rang."""
    return p.hear(what, since, timeout).at


# ----- the parts -----------------------------------------------------------------------------


@part('First start: introduction, account, phone setup')
def start() -> None:
    began = time.monotonic()
    p.launch()
    p.wait('Next', timeout=90)
    say(f'introduction after {time.monotonic() - began:.1f} s')
    p.shot('intro-1')
    p.tap('Next', settle=1)
    p.shot('intro-2')
    p.tap('Next', settle=1)
    p.wait('Get started')
    p.shot('intro-3')
    began = time.monotonic()
    p.tap('Get started')
    first = p.wait('Make sure it rings.', 'Your phone is ready.', timeout=90)
    check(True, f'account made and plan loaded in {time.monotonic() - began:.1f} s')
    check(str(first) == 'Make sure it rings.', 'the phone setup opens by itself')
    time.sleep(1)
    p.shot('setup-new')
    allow_all()
    for _ in range(4):
        p.swipe(-0.6)
    p.shot('setup-done')
    check(p.sees('Your phone is ready.'), 'everything Android asks for is allowed')


@part('Test reminder from the phone setup')
def test_reminder() -> None:
    p.open('deepwork://setup')
    p.press('Test reminder')
    since = p.now()
    shown = p.hear(r'^test test-\d+: shown', since, 30).at
    check(abs(shown - since - 10) < 3, f'shown {shown - since:.1f} s after the tap (10 s asked)')
    p.u2.open_notification()
    p.wait('This is how your reminders look.', timeout=10)
    p.shot('reminder-in-shade')
    p.tap(re.compile('^OK$', re.I))
    p.hear(r'pressed ok', since, 10)
    check(until(lambda: 'Test reminder' not in p.notes(), 8), 'OK puts it away')
    p.back()


@part('Test call with the screen off')
def test_call() -> None:
    p.open('deepwork://setup')
    p.press('Test call')
    since = p.now()
    p.sleep()
    check(not p.awake(), 'the screen is off')
    rang = ring(since, 40)
    check(abs(rang - since - 10) < 4, f'rang {rang - since:.1f} s after the tap (10 s asked)')
    check(until(p.awake, 6), 'the call turns the screen on')
    check(until(lambda: CALL_SCREEN in p.front(), 6), f'the ringing screen is in front ({p.front()})')
    p.wait('Answer', timeout=10)
    p.shot('call-ringing')
    check(p.sees('This is how your calls look.'), 'it says what the call is about')
    p.tap('Answer')
    answered = p.hear(r'answered', since, 10).at
    p.wait('End call', timeout=45)
    say(f'talking {p.now() - answered:.1f} s after the answer')
    p.shot('call-talking')
    turn = p.wait(re.compile('^(Listening… just talk|Please use the buttons)$'), timeout=60)
    say(f'then: {turn}')
    p.shot('call-listening')
    p.tap('End call')
    p.hear(r'ended', since, 15)
    check(until(lambda: CALL_SCREEN not in p.front(), 10), 'the call screen closes')
    p.wake()


SCREENS = {
    'today': r'Deep work now',
    'goals': r"What you're working toward",
    'insights': r'By goal',
    'settings': r'Reminders and calls',
    'schedule': r'.',
    'reminders': r'My reminders',
    'reminder': r'New reminder',
    'commitment': r'Add a commitment',
    'new-goal': r'.',
    'setup': r'Phone setup',
    'privacy': r'Privacy policy',
    'assistant': r'.',
}


@part('Every screen by its link')
def screens() -> None:
    for name, words in SCREENS.items():
        since = p.now()
        p.open(f'deepwork://{name}')
        found = until(lambda: p.sees(re.compile(words), app=APP), 15)
        time.sleep(1)
        p.shot(f'screen-{name}')
        bad = p.crashes(since)
        check(found and not bad and APP in p.front(), f'{name}{": " + "; ".join(bad) if bad else ""}')


@part('Deleting the account')
def tidy() -> None:
    p.open('deepwork://settings')
    p.press('Delete all my data')
    p.wait('Type DELETE to confirm')
    field = next(n for n in p.nodes() if n.kind == 'EditText' and n.app == APP)
    p.tap_at(*field.middle)
    time.sleep(1)
    p.type('DELETE')
    p.shot('delete')
    p.press('Delete everything')
    p.wait('Next', timeout=45)
    check(True, 'the account is gone and the app starts fresh')
    check(until(lambda: not p.notes(), 5), 'no reminders are left on the phone')


# ----- all of it -----------------------------------------------------------------------------


def main() -> int:
    global p
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument('--apk', required=True)
    args.add_argument('--out', default='out')
    args.add_argument('--only', default='', help='parts to run between the first start and the clean-up, separated by commas')
    given = args.parse_args()
    only = {x.strip() for x in given.only.split(',') if x.strip()}

    out = Path(given.out)
    p = Phone(out)
    print(f"Android {sh('getprop ro.build.version.release').strip()} (API {p.api}), {p.width}x{p.height}, {sh('getprop ro.product.model').strip()}, {sh('date').strip()}", flush=True)
    adb('install', '-r', given.apk, timeout=240)
    say(re.sub(r'\s+', ' ', sh(f"dumpsys package {APP} | grep -E 'versionName|versionCode' | head -2")))

    began = p.now()
    for name, title, fn in PARTS:
        if only and name not in only and name not in ('start', 'tidy'):
            continue
        RESULTS.append({'part': name, 'title': title, 'checks': []})
        print(f'\n== {title} [{name}]', flush=True)
        t, since = time.monotonic(), p.now()
        try:
            fn()
        except Exception as e:
            if not isinstance(e, Failed):
                traceback.print_exc(file=sys.stdout)
            check(False, str(e) or type(e).__name__)
            try:
                p.shot(f'{name}-failed')
                p.dump(f'{name}-failed')
            except Exception as again:
                say(f'no picture of it: {again}')
        for bad in p.crashes(since):
            check(False, bad)
        RESULTS[-1]['seconds'] = round(time.monotonic() - t, 1)
        if name == 'start' and not all(c['ok'] for c in RESULTS[-1]['checks'][:1] or [{'ok': False}]):
            print('Without a first start there is nothing more to try.')
            break

    print('\n== What the ringing engine logged')
    for x in p.heard('.', began):
        print(f"{time.strftime('%H:%M:%S', time.gmtime(x.at + 5 * 3600))}.{int(x.at % 1 * 1000):03d} {x.level} {x.text}")
    print('\n== Errors and warnings of the app')
    for x in [y for y in p.lines if y.at >= began and y.tag == 'ReactNativeJS' and y.level in 'WE'][:60]:
        print(f'{x.level} {x.text}')

    p.stop_logs()
    (out / 'results.json').write_text(json.dumps(RESULTS, indent=2, ensure_ascii=False))
    print('\n== Pictures (small)')
    for name, picture in p.shots:
        print(f'@@{name} {picture}')

    bad = [(r['title'], c['what']) for r in RESULTS for c in r['checks'] if not c['ok']]
    total = sum(len(r['checks']) for r in RESULTS)
    print(f'\n== {total - len(bad)} of {total} checks passed')
    for r in RESULTS:
        wrong = sum(not c['ok'] for c in r['checks'])
        print(f"  {'NO ' if wrong or not r['checks'] else 'ok '} {r['title']} ({r.get('seconds', 0)} s)")
    for title, what in bad:
        print(f'  - {title}: {what}')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
