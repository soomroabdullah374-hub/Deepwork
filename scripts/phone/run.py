#!/usr/bin/env python3
"""Uses DeepWork on a virtual phone the way a person does, and checks what it promises.

    python3 scripts/phone/run.py --apk deepwork.apk --out out [--group calls] [--only test_call,missed] [--old older.apk]

The groups run on phones of their own, side by side: "usual" (the promise itself: no goal,
something on the schedule and a reminder, a notification 30 and a call 15 minutes before, on
every Android), "calls" (calls in every situation), "asleep" (the app closed, the phone
locked, sleeping or restarted), "voice" (someone really speaks, in a call and to the assistant),
"update" (an older DeepWork finds the new one, puts it in place and still rings), "old" (the new
one installed over the published 1.3.1), "life" (everyday use: goals, the schedule, the timer,
the assistant, no internet, Roman Urdu) and, only when asked for, "published" (the file that is
out, from the link people get).

It talks to the real server, with an account the app makes for itself. The last part deletes
that account through the app's own settings. Pictures and logs land in the output folder.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import traceback
import urllib.request
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

from phone import APP, SYSTEM_UI, Failed, Line, Node, Phone, adb, sh, until
from releases import Releases

p: Phone
shop: Releases | None = None  # only for the part "update"
new_app: Path
RESULTS: list[dict] = []
CALL_SCREEN = 'CallActivity'
KARACHI = 5 * 3600  # the time zone of the virtual phone
KILN = (184, 83, 47)  # the colour behind the logo
PAGES = ((245, 244, 237), (20, 20, 19))  # and behind the app's pages, by day and by night
# the last version that can not update itself, as it was published
OLD = 'https://github.com/soomroabdullah374-hub/Deepwork/releases/download/v1.3.1-build11/DeepWork-1.3.1-build11.apk'
OLD_CODE, OLD_SUM = 6, '7e2ec85f43e963ef845c75998ffa0f3845b052a7436b463839ec1e3455ec2c16'
NEWEST = 'https://github.com/soomroabdullah374-hub/Deepwork/releases/latest/download'
BOTH = (30, 34)  # Android 11, what a Vivo Y51 runs, and Android 14
EVERY = ()
GYM = re.compile('gym|جم|جیم|جام', re.I)  # as it is heard through the microphone of a virtual phone


@dataclass
class Part:
    name: str
    title: str
    group: str  # empty: in every group (the first start and the clean-up)
    apis: tuple[int, ...]  # empty: on every Android
    run: Callable[[], None]


PARTS: list[Part] = []


def part(title: str, group: str = '', apis: tuple[int, ...] = BOTH):
    def add(fn: Callable[[], None]):
        PARTS.append(Part(fn.__name__, title, group, apis, fn))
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
        return next((n for n in p.nodes() if n.app not in (APP, SYSTEM_UI) and n.clickable and n.text.lower() in want), None)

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


def local(at: float) -> time.struct_time:
    return time.gmtime(at + KARACHI)


def stamp(at: float) -> str:
    return time.strftime('%H:%M:%S', local(at))


def hm(at: float) -> str:
    """The time as the app writes it, without AM or PM: 5:45."""
    t = local(at)
    return f'{t.tm_hour % 12 or 12}:{t.tm_min:02d}'


def next_minute(seconds: float) -> float:
    """The first full minute that is at least so many seconds away."""
    return math.ceil((p.now() + seconds) / 60) * 60


def left(due: float, more: float = 45) -> float:
    """How long to wait for something that is due then."""
    return max(5, due - p.now()) + more


def on_time(line: Line, due: float, what: str, most: float = 5) -> None:
    late = line.at - due
    check(-1 < late < most, f'{what} came {late:+.1f} s from its time ({stamp(due)})')


def words(what: str | re.Pattern) -> re.Pattern:
    """Small headings are drawn in capitals."""
    return re.compile(what, re.I) if isinstance(what, str) else what


def shows(what: str | re.Pattern, timeout: float = 15) -> bool:
    """Whether it comes up on this screen."""
    return bool(until(lambda: p.sees(words(what)), timeout, 0.5))


def finds(what: str | re.Pattern, timeout: float = 20) -> Node | None:
    """Looks for it on the whole page, again and again until the time is up."""

    def look() -> Node | None:
        try:
            return p.scroll_to(words(what), tries=8)
        except Failed:
            for _ in range(4):
                p.swipe(-0.6)
            return None

    return until(look, timeout, 0.5)


def push(button: str, timeout: float = 25) -> None:
    """Taps a button as soon as it can be used."""
    if not until(lambda: (n := p.find(button)) and n.enabled, timeout, 0.4):
        raise Failed(f'"{button}" can not be used. On screen: {p.words()}')
    p.tap(button)


@dataclass
class Item:
    """Something on the schedule or a reminder, made through the app's own form."""

    name: str
    start: float
    lead: int | None  # minutes before; None: no notification before it
    call: int | None  # minutes before, 0: at its time; None: no call at all
    key: str  # how the phone's alarms are named: the block, or custom:<reminder>
    since: float

    def log(self, which: str, what: str, minutes: int | None = None) -> str:
        """Matches the line the ringing engine logs about its "lead", "call" or "start"."""
        before = '' if minutes is None else rf':{minutes}(?!\d)'
        return rf'^\w+ {which}:{re.escape(self.key)}@\d+{before}\S*: {what}'

    def hear(self, which: str, what: str, due: float, minutes: int | None = None, more: float = 45) -> Line:
        return p.hear(self.log(which, what, minutes), self.since, left(due, more))

    def alarms(self) -> list[dict]:
        return [a for a in p.plan() if (a.get('group') or '').startswith(f'{self.key}@')]

    def planned(self) -> dict[str, float]:
        """When the phone will do what for it: its "lead", "call" and "start"."""
        return {k: a['at'] / 1000 for a in self.alarms() if (k := a['id'].split(':')[0]) in ('lead', 'call', 'start') and not a.get('unless_called')}

    def standby(self) -> float | None:
        """The call at its time, for when none has rung before."""
        return next((a['at'] / 1000 for a in self.alarms() if a.get('unless_called')), None)

    def rings(self, since: float = 0) -> list[Line]:
        return p.heard(self.log('call', 'rang'), max(since, self.since))


MADE: list[Item] = []  # still on the phone


def set_time(at: float) -> None:
    """In the open sheet: types the time and takes it."""
    p.fill('Type it', time.strftime('%H:%M', local(at)))
    p.tap(re.compile(rf'^Use {hm(at)}'))
    p.gone('Type it')


def set_minutes(tile: str, choice: int | str) -> None:
    """The notification and call tiles: so many minutes before, or one of the choices ("Off", "At its time")."""
    p.press(re.compile(rf'^{tile} (\d|Off|At)'))
    p.wait('Or type it')
    if isinstance(choice, int):
        p.fill('Or type it', f'{choice} min')
        p.tap(f'Use {choice} min')
    else:
        p.tap(choice)
    p.gone('Or type it')


def usual_times() -> None:
    """Nobody touched the two tiles: they say what applies to everything."""
    p.scroll_to(re.compile('^Notification '))
    check(p.sees('Notification 30 min, before') and p.sees('Call 15 min, before'), 'the form offers 30 and 15 minutes before by itself')


def made(name: str, start: float, lead: int | None, call: int | None, since: float) -> Item:
    """It is saved: finds it in the phone's plan and compares what is set there."""
    mine = until(lambda: next((a for a in p.plan() if a['id'].startswith('start:') and name in a['title'] and a['at'] == start * 1000), None), 25)
    if not mine:
        raise Failed(f'"{name}" was saved but the phone plans nothing for it: {[(a["id"], a["title"]) for a in p.plan()][:12]}')
    item = Item(name, start, lead, call, mine['group'].rsplit('@', 1)[0], since)
    MADE.append(item)
    wanted = {'start': start}
    if lead:
        wanted['lead'] = start - lead * 60
    if call is not None:
        wanted['call'] = start - call * 60
    wanted = {k: at for k, at in wanted.items() if at > p.now()}  # too late for the others
    planned, standby = item.planned(), item.standby()
    ids = [a['id'] for a in item.alarms()]
    set_on_phone = until(lambda: set(ids) <= set(p.memory('armed') or {}), 10)
    check(
        planned == wanted and set_on_phone and standby == (start if call else None),
        f'"{name}" is set on the phone: ' + ', '.join(f'{k} {stamp(at)}' for k, at in sorted(planned.items(), key=lambda x: x[1]))
        + (f', and a call at {stamp(standby)} if none rang before' if standby else ''),
    )
    return item


def book(name: str, start_in: float, lead: int | None = None, call: int | None = None, focus: bool = True) -> Item:
    """Puts something on the schedule that starts in about so many seconds. Times left out stay as they are, 0 is off."""
    since = p.now()
    p.open(f"deepwork://commitment?date={time.strftime('%Y-%m-%d', local(since + start_in + 60))}")
    p.wait('Add to your schedule', timeout=30)
    p.fill('Name', name)
    if focus:
        p.press('Deep work with a timer')
    p.press(re.compile('^Starts '))
    p.wait('When does it start?')
    start = next_minute(start_in)
    set_time(start)
    if lead is None and call is None:
        usual_times()
    if lead is not None:
        set_minutes('Notification', lead or 'Off')
    if call is not None:
        set_minutes('Call', call or 'Off')
    if not finds('^No clash'):
        raise Failed(f'"{name}" can not be saved. On screen: {p.words()}')
    p.shot(f'form-{name.split()[0].lower()}')
    push('Add to schedule')
    p.gone(re.compile('^No clash'), timeout=30)  # Today and My schedule have buttons named like the form and its button
    return made(name, start, (30 if lead is None else lead) or None, (15 if call is None else call) or None, since)


def remind(name: str, at: float, lead: int | None = None, call: int | str | None = None) -> Item:
    """Sets a reminder. Times left out stay as they are; a call can be "At its time" or "Off"."""
    since = p.now()
    p.open('deepwork://reminder')
    p.wait('New reminder', timeout=20)
    p.fill('What', name)
    p.press(re.compile('^Time '))
    p.wait('At what time?')
    set_time(at)
    if lead is None and call is None:
        usual_times()
    if lead is not None:
        set_minutes('Notification', lead or 'Off')
    if call is not None:
        set_minutes('Call', call)
    p.shot(f'reminder-{name.split()[0].lower()}')
    push('Set reminder')
    p.gone('Set reminder', timeout=25)
    return made(name, at, (30 if lead is None else lead) or None, {None: 15, 'Off': None, 'At its time': 0}.get(call, call), since)


def remove(item: Item) -> None:
    """Deletes it again, so that nothing more comes for it."""
    if item.key.startswith('custom:'):
        p.open(f"deepwork://reminder?id={item.key.removeprefix('custom:')}")
        p.press('Delete reminder')
    else:
        p.open(f'deepwork://item/{item.key}')
        p.press('Delete it')
        p.tap('Delete')
    gone = until(lambda: not item.alarms(), 20)
    if item in MADE:
        MADE.remove(item)
    check(gone, f'deleting "{item.name}" also takes it off the phone')


def first_planned(title: str, kind: str = 'start') -> dict:
    """The next thing the phone is going to do about something with this name."""
    found = until(lambda: next((a for a in p.plan() if a['kind'] == kind and title in a['title']), None), 15)
    if not found:
        raise Failed(f'the phone plans nothing for "{title}"')
    return found


def told(start: str, since: float) -> str | None:
    """What the phone answered to a pressed button, in a few words over the screen."""
    line = until(lambda: next(iter(p.heard(f'^said: {start}', since)), None), 8, 0.2)
    return line and line.text.removeprefix('said: ')


def open_shade(title: str) -> bool:
    """Pulls the notifications down until the one with this title is there."""
    for _ in range(3):
        p.u2.open_notification()
        if until(lambda: p.sees(re.compile(re.escape(title)), app=SYSTEM_UI), 6):
            return True
    return False


def shade_button(title: str, button: str) -> bool:
    """Opens the notifications and presses a button on the one with this title."""
    if not open_shade(title):
        return False
    want = re.compile(f'^{re.escape(button)}$', re.I)
    for _ in range(3):
        if until(lambda: p.sees(want), 2):
            p.tap(want)
            return True
        # folded, or in a bundle: its arrow is the one closest to the title
        nodes = p.nodes()
        head = p.find(re.compile(re.escape(title)), nodes=nodes)
        arrows = [n for n in nodes if 'expand_button' in n.id or n.label.lower() == 'expand']
        if head and arrows:
            p.tap_at(*min(arrows, key=lambda n: abs(n.middle[1] - head.middle[1])).middle)
    return False


def close_shade() -> None:
    sh('cmd statusbar collapse')
    time.sleep(0.8)


def talking(*buttons: str) -> None:
    """Answers the call on the screen and waits until DeepWork speaks."""
    p.tap('Answer', timeout=12)
    p.wait('End call', timeout=45)
    for b in buttons:
        check(p.sees(b), f'the call has the button "{b}"')


def call_over(timeout: float = 45) -> None:
    check(until(lambda: CALL_SCREEN not in p.front(), timeout), 'the call closes by itself')


def deep_asleep() -> None:
    said = p.doze()
    check('forced in to deep idle' in said and not p.awake(), f'the screen is off and Android in its deepest sleep ({said})')


def lies_over(text: str) -> list[str]:
    """What the phone itself shows over the screen with this text. The small icons beside the clock only have a label."""
    return [n.text for n in p.nodes() if n.app == SYSTEM_UI and text.lower() in n.text.lower()]


def dark_edges(what: str) -> None:
    """The last picture: no light strip behind the clock or the phone's own buttons."""
    top, low = p.brightness(0, 0.02), p.brightness(0.985, 1)
    check(top < 70 and low < 70, f'{what} is dark up to both edges (top {top}, bottom {low} of 255)')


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


def delete_account() -> None:
    p.open('deepwork://settings')
    p.press('Delete all my data')
    p.fill('Type DELETE to confirm', 'DELETE')
    p.shot('delete')
    push('Delete everything')
    p.wait('Next', timeout=45)
    check(True, 'the account is gone and the app starts fresh')


def on_phone() -> int:
    """The version code of the DeepWork that is installed."""
    found = re.search(r'versionCode=(\d+)', sh(f'dumpsys package {APP}'))
    return int(found[1]) if found else 0


def due_within(minutes: float) -> list[str]:
    return [i for i, at in (p.memory('armed') or {}).items() if -60 < at / 1000 - p.now() < minutes * 60]


def by_itself() -> bool:
    """From Android 12 on: allowed once, it comes while the phone lies still on Wi-Fi. Not when something is due soon."""
    p.open('deepwork://setup')
    title = p.scroll_to('Updates by themselves')
    p.shot('update-setup')
    page = next(n for n in sorted(p.nodes(), key=lambda n: n.box[1]) if n.says('Open the page') and n.box[1] > title.box[1])
    p.tap_at(*page.middle)
    p.tap('Allow from this source')
    time.sleep(1)
    p.shot('update-allowed')
    p.back()
    # Android may have closed the app over this
    p.open('deepwork://setup')
    check(finds('^Updates by themselves, done'), 'the phone setup has the step for updates, and it is done')
    p.open('deepwork://update')
    check(finds('^You can also just wait'), f'the page of the update says that it comes by itself: {p.words(400)}')
    p.shot('update-by-itself')

    tea = remind('Take the tea out', next_minute(110), lead=0, call='At its time')
    p.home()
    p.sleep()
    job = f'cmd jobscheduler run -f {APP} 4711'
    say(sh(job).strip())
    check(until(lambda: shop.given >= len(shop.app), 60), 'lying there it fetches the new version')
    time.sleep(8)
    check(on_phone() < shop.newest['code'], f'but it waits: something is due ({due_within(30)})')
    on_time(tea.hear('call', 'rang', tea.start, 0), tea.start, 'the call that is due')
    p.tap('Decline', timeout=12)
    p.hear(tea.log('call', 'declined'), tea.since, 10)
    p.wake()
    remove(tea)
    if soon := due_within(30.5):
        say(f'{soon} is due soon, so it keeps waiting, and here it is done by hand')
        return False
    p.home()
    p.sleep()
    say(sh(job).strip())
    done = until(lambda: on_phone() == shop.newest['code'], 90)
    check(done, 'after that it puts the new version in place, without a question')
    check(not p.awake(), 'and the screen stays off')
    return bool(done)


def by_hand() -> None:
    """The person taps "Update now"; the line breaks on the way; then Android asks."""
    p.open('deepwork://today')
    p.press(re.compile(r'^DeepWork \S+ is ready\. See what’s new and update'))
    now = p.wait(re.compile(r'^Update now \(\d+ MB\)$'))
    check(p.sees(re.compile('^You have 1\\.9\\.9\\.')) and finds(re.escape(shop.newest['news'][0])), f'its page says what is new: {now}')
    p.shot('update-page')
    if not shop.given:
        shop.break_at, shop.refuse = 0.4, 3
        p.tap(now.text or now.label)
        check(shows('^Downloading…', 10), 'it downloads')
        p.shot('update-downloading')
        check(shows('^The download stopped', 40), 'the line breaks, and the page says so')
        p.shot('update-stopped')
        push('Try again')
        until(lambda: shop.asked[-1][1] == 206, 20)
        check(shop.asked[-1][1] == 206, f'it goes on where it stopped, at byte {shop.asked[-1][0]:,} of {len(shop.app):,}')
    else:
        p.tap(now.text or now.label)

    end = time.monotonic() + 150
    while on_phone() < shop.newest['code'] and time.monotonic() < end:
        nodes = [n for n in p.nodes() if n.app not in (APP, SYSTEM_UI)]
        if not nodes:
            time.sleep(1)
            continue
        seen = ' · '.join(dict.fromkeys(str(n) for n in nodes if n.text or n.label))[:300]
        switch = next((n for n in nodes if n.kind == 'Switch'), None)
        if switch:
            if not switch.checked:
                p.tap_at(*switch.middle)
                time.sleep(1)
            p.shot('update-allow')
            say(f'Android: {seen} -> allowed')
            p.back()
        elif any(n.text.lower() in ('settings', 'update', 'install') and n.clickable for n in nodes):
            p.shot('update-android-asks')
            say(f'Android: {seen}')
            system_button('Settings', 'Update', 'Install')
        time.sleep(1)
    check(on_phone() == shop.newest['code'], 'Android puts the new version in place')
    if until(lambda: any(n.text.lower() in ('done', 'open') for n in p.nodes()), 15):
        p.shot('update-installed')
        system_button('Done')
    say(f'then: {p.words(200, system=False)!r} ({p.front()})')


@part('A newer version: it comes, nothing is lost, and the phone still rings', 'update')
def update() -> None:
    newest = shop.newest
    check(0 < on_phone() < newest['code'], f"an older DeepWork is on the phone ({on_phone()}, the newest is {newest['code']})")
    p.open('deepwork://today')
    check(finds(rf"^DeepWork {re.escape(newest['version'])} is ready"), 'Today says that a new version is there')
    p.shot('update-today')
    quiet = p.api >= 31
    # by itself it comes only when nothing is due in the next half hour
    item = book('Swimming', 41 * 60 if quiet else 560, lead=0, call=1, focus=False)
    since = p.now()
    if not quiet or not by_itself():
        by_hand()
    new = p.hear(r'^system: android.intent.action.MY_PACKAGE_REPLACED', since, 40)
    armed = p.hear(r'^armed [1-9]', new.at - 0.5, 30)
    check(True, f'the new version sets the reminders again {armed.at - new.at:.1f} s after it is there: {armed.text[:60]}')
    check(item.alarms() and set(a['id'] for a in item.alarms()) <= set(p.memory('armed') or {}), f'"{item.name}" is among them, {round((item.start - p.now()) / 60)} min ahead')
    check(until(lambda: 'No such file' in sh(f'su 0 ls /data/data/{APP}/cache/update 2>&1'), 10), 'the downloaded file is gone again')

    # nobody opens the new version
    p.home()
    deep_asleep()
    rang = item.hear('call', 'rang', item.start - 60)
    on_time(rang, item.start - 60, 'the call after the update')
    p.wait('Answer', timeout=10)
    p.shot('update-rings')
    check(p.sees(item.name), f'it says what for: {p.words(200)}')
    talking('OK')
    p.tap('OK')
    call_over()
    p.undoze()
    p.wake()

    p.open('deepwork://today')
    check(finds(rf'^{item.name}, {hm(item.start)}'), 'the new version opens with everything that was there')
    check(not p.sees(re.compile(r'^DeepWork \S+ is ready')), 'and has nothing more to update')
    p.shot('update-after')
    p.open('deepwork://settings')
    check(finds(rf"^You have version {re.escape(newest['version'])}"), f"the settings say it is {newest['version']}")
    p.shot('update-settings')
    remove(item)


def download(link: str, checksum: str) -> str:
    """A published app, as people download it."""
    app = urllib.request.urlopen(link, timeout=120).read()
    if hashlib.sha256(app).hexdigest() != checksum:
        raise Failed(f'{link} is not the file that was published ({len(app):,} bytes)')
    file = Path(tempfile.mkdtemp()) / 'published.apk'
    file.write_bytes(app)
    return str(file)


def libraries_unpacked(manifest: bytes) -> bytes:
    """The app's manifest (binary XML), with android:extractNativeLibs switched on."""
    names: list[int] = []
    at = 8
    while at < len(manifest):
        kind, head, size = struct.unpack_from('<HHI', manifest, at)
        if kind == 0x0180:  # what the attribute names stand for
            names = list(struct.unpack_from(f'<{(size - head) // 4}I', manifest, at + head))
        elif kind == 0x0102:  # a tag with its attributes
            start, each, count = struct.unpack_from('<HHH', manifest, at + 24)
            for i in range(count):
                attribute = at + 16 + start + i * each
                if struct.unpack_from('<I', manifest, attribute + 4)[0] == names.index(0x010104EA):
                    return manifest[:attribute + 16] + b'\xff' * 4 + manifest[attribute + 20:]
        at += size
    raise Failed('the manifest does not say how its libraries are kept')


def runs_here(published: str) -> str:
    """
    The published file as a virtual phone can run it. Its libraries are for the processors of
    real phones. Android translates them, but the app only finds them when Android unpacked
    them, so this copy asks for that: one switch in its manifest. It has to be signed again
    then, with the same key (the public one that comes with Expo's template).

    Android 11 stumbles over the 64-bit code of the app's JavaScript engine, newer ones know no
    other. So its copy has only the 32-bit code. (`install --abi` would do that too, but Android
    remembers it for the app and then refuses an update that has no such code.)
    """
    unusable = ('lib/arm64-v8a/',) if p.api <= 30 else ()
    folder = Path(published).parent
    copy, aligned = folder / 'copy.apk', folder / 'runs-here.apk'
    with zipfile.ZipFile(published) as old, zipfile.ZipFile(copy, 'w') as new:
        for item in old.infolist():
            if not re.match(r'META-INF/.*\.(SF|RSA|MF)$', item.filename) and not item.filename.startswith(unusable):
                content = old.read(item)
                new.writestr(item.filename, libraries_unpacked(content) if item.filename == 'AndroidManifest.xml' else content, item.compress_type)
    subprocess.run(['npm', 'pack', '--silent', 'expo-template-bare-minimum@sdk-58'], cwd=folder, check=True, timeout=120)
    with tarfile.open(next(folder.glob('expo-template-*.tgz'))) as template:
        key = folder / 'debug.keystore'
        key.write_bytes(template.extractfile('package/android/app/debug.keystore').read())
    tools = max(Path(os.environ['ANDROID_HOME'], 'build-tools').iterdir(), key=lambda v: [int(n) for n in re.findall(r'\d+', v.name)])
    subprocess.run([tools / 'zipalign', '-f', '-p', '4', copy, aligned], check=True, timeout=120)
    subprocess.run([tools / 'apksigner', 'sign', '--ks', key, '--ks-pass', 'pass:android', aligned], check=True, timeout=120)
    return str(aligned)


@part('The new version over the published 1.3.1: nothing to set up twice, and it rings', 'old')
def over_the_old() -> None:
    delete_account()
    adb('uninstall', APP)
    published = download(OLD, OLD_SUM)
    adb('install', published, timeout=240)
    check(on_phone() == OLD_CODE, f"the published 1.3.1 is on the phone, which runs {sh('getprop ro.product.cpu.abilist').strip()}")
    adb('install', '-r', str(new_app), timeout=240)
    check(on_phone() > OLD_CODE, 'Android takes the new version as an update of the published file')
    adb('uninstall', APP)
    adb('install', runs_here(published), timeout=240)

    # someone used it: here with an account the server knows, on the other phone with one it has never seen
    known = p.api > 30
    if not known:
        p.internet(False)
    p.launch()
    p.tap('Next', timeout=120, settle=1.5)
    p.tap('Next', settle=1.5)
    p.tap('Get started')
    if known:
        p.wait(re.compile('^Your first goal starts here'), timeout=60)
    else:
        time.sleep(5)
        p.wait('Get started')  # without internet it gets no account and stays here
    p.shot('old-first')
    if known:
        p.open('deepwork://commitment')
        p.fill('Name', 'Gym')
        if not finds('^No clash'):
            raise Failed(f'the old version can not save anything. On screen: {p.words()}')
        push('Save commitment')
        p.gone('Add a commitment', timeout=30)
        p.shot('old-planned')
    p.home()
    if not known:
        p.internet(True)

    since = p.now()
    adb('install', '-r', str(new_app), timeout=240)
    p.hear(r'^system: android.intent.action.MY_PACKAGE_REPLACED', since, 40)
    check(on_phone() > OLD_CODE, 'the new version is installed over the one that was used')
    p.launch()
    first = p.wait('Make sure it rings.', 'Your phone is ready.', 'Next', 'Today', timeout=90)
    if str(first) == 'Today':  # the setup comes over it a moment later
        first = p.wait('Make sure it rings.', 'Your phone is ready.', timeout=20)
    check(str(first) != 'Next', 'there is no introduction again')
    check(shows('^Make sure it rings', 5), 'the phone setup opens by itself')
    time.sleep(1)
    p.shot('old-setup')
    allow_all()
    if known:
        gym = first_planned('Gym')
        check(True, f"what was planned in the old version is there, and the phone will remind of it ({stamp(gym['at'] / 1000)})")

    tea = remind('Take the tea out', next_minute(110), lead=0, call='At its time')
    p.open('deepwork://today')
    check(finds(f'^Reminder: {tea.name}'), 'Today shows what is planned')
    p.shot('old-today')
    p.home()
    deep_asleep()
    on_time(tea.hear('call', 'rang', tea.start, 0), tea.start, 'the call')
    p.wait('Answer', timeout=10)
    p.shot('old-rings')
    p.tap('Decline', timeout=12)
    p.hear(tea.log('call', 'declined'), tea.since, 10)
    p.undoze()
    p.wake()
    remove(tea)

    p.close_app()
    p.launch()
    p.wait('Today', timeout=60)
    time.sleep(5)
    check(not p.sees('Make sure it rings.'), 'the next start goes straight to Today')
    p.open('deepwork://settings')
    check(finds('^You have version [2-9]'), f'the settings say which version it is: {p.find(re.compile("^You have version"))}')


@part('The file that is out, from the link people get: it starts, reminds and calls', 'published')
def published() -> None:
    feed = json.load(urllib.request.urlopen(f'{NEWEST}/latest.json', timeout=60))
    file = download(f'{NEWEST}/DeepWork.apk', feed['sha256'])
    check(True, f"the link gives {feed['version']} ({feed['size']:,} bytes), the same file phones hear of as an update")
    delete_account()
    adb('uninstall', APP)
    adb('install', runs_here(file), timeout=240)
    check(on_phone() == feed['code'], f"{feed['version']} is on the phone")
    start()

    gym = book('Gym', 290, lead=3, call=1, focus=False)
    p.close_app()
    deep_asleep()
    on_time(gym.hear('lead', 'shown', gym.start - 180), gym.start - 180, 'the notification')
    on_time(gym.hear('call', 'rang', gym.start - 60), gym.start - 60, 'the call')
    p.wait('Answer', timeout=10)
    p.shot('published-rings')
    talking('OK')
    time.sleep(1)
    p.shot('published-talking')
    p.tap('OK')
    call_over()
    p.undoze()
    p.wake()
    p.open('deepwork://today')
    check(finds(rf'^{gym.name}, {hm(gym.start)}'), 'Today shows what is planned')
    p.shot('published-today')
    remove(gym)

    p.open('deepwork://settings')
    for _ in range(4):  # its answer stays on the screen for three seconds only
        p.press('Look for updates')
        if answer := until(lambda: p.find('You have the newest version.') or p.find(re.compile('^Can’t look for updates')), 7, 0.1):
            break
    check(str(answer) == 'You have the newest version.', f'it finds the place where updates come from, and knows that it is the newest: {answer}')


@part('Test reminder from the phone setup', 'calls')
def test_reminder() -> None:
    p.open('deepwork://setup')
    p.press('Test reminder')
    since = p.now()
    shown = p.hear(r'^test test-\S+: shown', since, 30).at
    check(abs(shown - since - 10) < 3, f'shown {shown - since:.1f} s after the tap (10 s asked)')
    p.u2.open_notification()
    p.wait('This is how your reminders look.', timeout=10)
    p.shot('reminder-in-shade')
    p.tap(re.compile('^OK$', re.I))
    p.hear(r'pressed ok', since, 10)
    check(until(lambda: 'Test reminder' not in p.notes(), 8), 'OK puts it away')
    close_shade()


@part('Test call with the screen off', 'calls')
def test_call() -> None:
    p.open('deepwork://setup')
    p.press('Test call')
    since = p.now()
    p.sleep()
    check(not p.awake(), 'the screen is off')
    rang = p.hear(r'^test test-\S+: rang', since, 40).at
    check(abs(rang - since - 10) < 4, f'rang {rang - since:.1f} s after the tap (10 s asked)')
    check(until(p.awake, 6), 'the call turns the screen on')
    check(until(lambda: CALL_SCREEN in p.front(), 6), f'the ringing screen is in front ({p.front()})')
    p.wait('Answer', timeout=10)
    time.sleep(2)  # a banner would have come by now
    p.shot('call-ringing')
    dark_edges('the ringing screen')
    check(p.sees('This is how your calls look.'), 'it says what the call is about')
    check(not lies_over('calling') and not lies_over('Decline'), f'no banner lies over it ({p.words(120, system=True)})')
    check(not p.heard('no_screen', since), 'the engine saw its screen come up')
    p.tap('Answer')
    answered = p.hear(r'answered', since, 10).at
    p.wait('End call', timeout=45)
    say(f'talking {p.now() - answered:.1f} s after the answer')
    p.shot('call-talking')
    dark_edges('the call')
    turn = p.wait(re.compile('^(Listening… just talk|Please use the buttons)'), timeout=60)
    say(f'then: {turn}')
    p.shot('call-listening')
    p.tap('End call')
    p.hear(r'ended', since, 15)
    check(until(lambda: CALL_SCREEN not in p.front(), 10), 'the call screen closes')
    p.wake()


@part('A call while the phone is in use', 'calls')
def in_use() -> None:
    p.open('deepwork://setup')
    p.press('Test call')
    since = p.now()
    p.home()
    rang = p.hear(r'^test test-\S+: rang', since, 40)
    on_time(rang, since + 10, 'the call', 4)
    time.sleep(1.5)
    p.shot('call-on-home-screen')
    check(CALL_SCREEN not in p.front(), 'on the home screen it does not cover what you are doing')
    banner = re.compile('^Decline$', re.I)
    seen = until(lambda: p.sees(banner) and p.sees(re.compile('^Answer$', re.I)), 5)
    if check(seen, 'a banner offers Answer and Decline'):
        p.tap(banner)
    else:
        check(shade_button('Test call', 'Decline') or shade_button('calling', 'Decline'), 'Decline is in the notifications')
        close_shade()
    p.hear(r'^test test-\S+: declined', since, 10)
    check(until(lambda: not [n for n in p.notes() if 'Test call' in n or 'calling' in n], 8), 'Decline ends it')

    p.open('deepwork://setup')
    p.press('Test call')
    since = p.now()
    rang = p.hear(r'^test test-\S+: rang', since, 40)
    check(until(lambda: CALL_SCREEN in p.front(), 4), 'with DeepWork open the ringing screen comes at once')
    time.sleep(2)
    p.shot('call-inside-app')
    check(not lies_over('calling') and not lies_over('Decline'), f'no banner lies over it ({p.words(120, system=True)})')
    p.tap('Decline')
    p.hear(r'^test test-\S+: declined', since, 10)
    check(until(lambda: CALL_SCREEN not in p.front(), 8), 'Decline closes it')


@part('No goal: a notification 30 and a call 15 minutes before, app closed, phone locked and asleep', 'usual', EVERY)
def usual() -> None:
    """The promise itself, with the times nobody has touched: one thing on the schedule, one reminder three minutes later.

    Some of the phones have no internet from then on: nothing but the phone itself can remind.
    """
    alone = p.api in (31, 34)
    p.open('deepwork://settings')
    check(finds('^Notification, 30 min before') and finds('^Call, 15 min before'), 'the settings of a new account: 30 and 15 minutes before')
    p.shot('usual-settings')
    item = book('Maths class', 33.5 * 60, focus=False)
    own = remind('Take the medicine', item.start + 180)
    state = p.saved('state')['state']
    check(state['goals'] == [], f"there is no goal, only {len(state['commitments'])} thing on the schedule and {len(state['reminders'])} reminder")
    p.open('deepwork://today')
    time.sleep(1.5)
    p.shot('usual-today')
    since = p.now()
    sh('locksettings set-pin 1234')
    try:
        if alone:
            p.internet(False)
            check(not p.online(), 'and no internet from now on')
        p.close_app()
        deep_asleep()
        check(p.locked() and not p.alive(), 'the phone is locked and the app closed')

        for x in (item, own):
            due = x.start - 30 * 60
            on_time(x.hear('lead', 'shown', due, 30), due, f'the notification about "{x.name}"')
            check(f'{x.name} in 30 min' in p.notes(), f'the notifications: {p.notes()}')

        due = item.start - 15 * 60
        rang = item.hear('call', 'rang', due, 15)
        on_time(rang, due, f'the call about "{item.name}"')
        check(until(p.awake, 6), 'the call turns the screen on')
        check(until(lambda: CALL_SCREEN in p.front(), 6), 'the ringing screen lies over the lock screen')
        p.wait('Answer', timeout=10)
        p.shot('usual-ringing')
        check(p.sees(item.name) and p.sees(re.compile('in 15 min')), f'it says what for: {p.words(200)}')
        talking('OK', 'Again in 10 min', 'Not today')
        time.sleep(1)
        p.shot('usual-talking')
        p.tap('OK')
        call_over()
        check(p.locked(), 'the phone is still locked after the call')
        say('the app is closed again' if p.close_app(must=False) else 'the app stays in memory')
        deep_asleep()

        due = own.start - 15 * 60
        rang = own.hear('call', 'rang', due, 15)
        on_time(rang, due, f'the call about "{own.name}"')
        p.wait('Answer', timeout=10)
        p.shot('usual-ringing-reminder')
        check(p.sees(own.name), f'it says what for: {p.words(200)}')
        gone = p.hear(own.log('call', 'missed'), rang.at, 75)
        check(until(lambda: 'Missed call from DeepWork' in p.notes(), 5), f'nobody answered: {p.notes()}')
        deep_asleep()
        again = p.hear(own.log('call', 'rang'), gone.at + 20, 330)
        check(285 < again.at - gone.at < 315, f'it calls a second time {again.at - gone.at:.0f} s later')
        p.wait('Decline', timeout=10)
        p.tap('Decline')
        p.hear(own.log('call', 'declined'), again.at, 10)
        deep_asleep()

        for x in (item, own):
            on_time(x.hear('start', 'shown', x.start), x.start, f'"It\'s time: {x.name}"')
            check(f"It's time: {x.name}" in p.notes(), f'the notifications: {p.notes()}')
        time.sleep(20)
        check(len(item.rings()) == 1 and len(own.rings()) == 2, f'no call too many: {[x.text for x in [*item.rings(), *own.rings()]]}')
    finally:
        p.undoze()
        p.wake('1234')
        p.forget_pin('1234')
        if alone:
            p.internet(True)
    p.home()
    open_shade(own.name)
    time.sleep(1)
    p.shot('usual-notes')
    check(shade_button(f"It's time: {own.name}", 'Done'), 'the reminder has the button "Done"')
    check(told('Marked as done', since), 'the phone confirms it')
    close_shade()
    p.open(f'deepwork://item/{item.key}')
    check(finds('^What your phone did$'), 'the page of the class tells what the phone did')
    p.shot('usual-what-it-did')
    remove(own)
    remove(item)


@part('A session comes up: app closed, phone locked with a PIN and asleep', 'asleep')
def locked() -> None:
    item = book('Physics revision', 270, lead=3, call=1)
    p.shot('booked')
    sh('locksettings set-pin 1234')
    try:
        p.close_app()
        deep_asleep()
        check(p.locked(), 'the phone is locked')
        lead = item.hear('lead', 'shown', item.start - 180)
        on_time(lead, item.start - 180, 'the reminder')
        rang = item.hear('call', 'rang', item.start - 60)
        on_time(rang, item.start - 60, 'the call')
        check(until(p.awake, 6), 'the call turns the screen on')
        check(until(lambda: CALL_SCREEN in p.front(), 6), 'the ringing screen lies over the lock screen')
        p.wait('Answer', timeout=10)
        p.shot('locked-ringing')
        check(p.sees(item.name), f'it says what for: {p.words(200)}')
        talking('Start now', '10 min later', 'Not today')
        p.shot('locked-talking')
        p.tap('10 min later')
        call_over()
        item.hear('call', 'ended', p.now(), more=5)
        check(p.locked(), 'the phone is still locked after the call')
        p.shot('locked-after')
    finally:
        p.undoze()
        p.wake('1234')
        p.forget_pin('1234')
    moved = item.start + 600
    p.open('deepwork://today')
    check(finds(rf'^{item.name}, {hm(moved)}'), f'Today shows the new time {hm(moved)}')
    p.shot('moved-by-the-call')
    check(until(lambda: item.planned().get('start') == moved, 15), 'and the phone is set for the new time')
    remove(item)


@part('Nobody answers: a missed call, and a second one after five minutes', 'calls')
def missed() -> None:
    item = book('Gym', 230, lead=0, call=2, focus=False)  # the note about the missed call stays up a minute
    p.close_app()
    p.sleep()
    rang = item.hear('call', 'rang', item.start - 120)
    on_time(rang, item.start - 120, 'the call')
    gone = p.hear(item.log('call', 'missed'), rang.at, 75)
    check(45 < gone.at - rang.at < 60, f'it rings for {gone.at - rang.at:.0f} s')
    p.wake()
    check(until(lambda: 'Missed call from DeepWork' in p.notes(), 5), f'a note says so: {p.notes()}')
    p.u2.open_notification()
    check(shows(r"^Gym · I'll call again in 5 min"), 'folded, it says what it was about and that it calls again in 5 minutes')
    p.shot('missed-call-note')
    close_shade()
    start = item.hear('start', 'shown', item.start)
    on_time(start, item.start, '"It\'s time" at the start')
    p.sleep()
    again = p.hear(item.log('call', 'rang'), gone.at + 20, 330)
    check(285 < again.at - gone.at < 315, f'the second call comes {again.at - gone.at:.0f} s after the first one ended')
    check(not p.heard(item.log('call', 'rang', 0), item.since), 'and none in between: the first one was the call about it')
    p.wait('Decline', timeout=10)
    p.shot('second-call')
    p.tap('Decline')
    p.hear(item.log('call', 'declined'), again.at, 10)
    p.wake()
    p.u2.open_notification()
    p.tap(re.compile("^It's time: Gym"))
    check(shows('^Gym$', 40) and finds('^On your schedule$'), f'tapping a note opens the closed app on the right page: {p.words(200)}')
    p.shot('opened-by-the-note')
    remove(item)


@part('“10 min later” on a reminder while the app is closed', 'asleep')
def buttons() -> None:
    item = book('Chemistry notes', 250, lead=2, call=1)
    p.close_app()
    lead = item.hear('lead', 'shown', item.start - 120)
    on_time(lead, item.start - 120, 'the reminder')
    time.sleep(1)
    p.shot('reminder-banner')
    say(f'on screen: {p.words(300, system=True)}')
    wanted = re.compile('^10 min later$', re.I)
    if p.sees(wanted):
        p.tap(wanted)
    else:
        check(shade_button(f'{item.name} in 2 min', '10 min later'), 'the reminder has the button "10 min later"')
    p.shot('moved-message')
    p.hear(item.log('lead', 'pressed snooze'), lead.at, 10)
    moved = item.start + 600
    note = told('Moved to', lead.at)
    check(note and hm(moved) in note, f'the phone confirms it: {note}')
    close_shade()
    # the app stays closed: a sync in the background works out the new times
    there = until(lambda: item.planned().get('start') == moved, 60, 1)
    check(there, 'the new times are planned without opening the app')
    time.sleep(max(0, item.start + 15 - p.now()))
    old = p.heard(item.log('(call|start)', '(rang|shown)'), item.start - 90)
    check(not old, f'nothing comes at the old time {[x.text for x in old]}')
    p.open('deepwork://today')
    check(finds(rf'^{item.name}, {hm(moved)}'), f'Today shows the new time {hm(moved)}')
    remove(item)


@part('The phone restarts and nobody opens the app', 'asleep')
def restart() -> None:
    item = book('Math practice', 390, lead=2, call=1)
    before = p.now()
    p.restart()
    say(f'started again after {p.now() - before:.0f} s')
    boot = p.hear(r'^system: android.intent.action.BOOT_COMPLETED', before, 150)
    armed = p.hear(r'^armed [1-9]', boot.at - 0.5, 30)
    check(True, f'the reminders are set again {armed.at - boot.at:.1f} s after the phone is up: {armed.text[:60]}')
    lead = item.hear('lead', 'shown', item.start - 120)
    on_time(lead, item.start - 120, 'the reminder')
    rang = item.hear('call', 'rang', item.start - 60)
    on_time(rang, item.start - 60, 'the call')
    time.sleep(2)
    p.shot('call-after-restart')
    if CALL_SCREEN in p.front():
        p.tap('Remind me in 10 min')
        p.hear(item.log('call', 'later'), rang.at, 10)
        note = told("I'll remind you again at", rang.at)
        check(note, f'"Remind me in 10 min" is confirmed: {note}')
    else:
        check(shade_button('calling', 'Decline') or shade_button(item.name, 'Decline'), 'the banner can be answered')
        close_shade()
    remove(item)


@part('“Call back” on a missed call, app closed', 'asleep')
def call_back() -> None:
    item = remind('Phone Bilal', next_minute(150), lead=0, call='At its time')
    p.close_app()
    p.sleep()
    rang = item.hear('call', 'rang', item.start, 0)
    p.hear(item.log('call', 'missed'), rang.at, 75)
    p.wake()
    check(shade_button('Missed call from DeepWork', 'Call back'), 'the note about the missed call has the button "Call back"')
    p.wait('End call', timeout=45)
    time.sleep(1)
    p.shot('called-back')
    check(p.sees(item.name) and p.sees('Done'), f'the call opens and says what it is about: {p.words(300)}')
    p.hear(item.log('call', 'answered'), rang.at, 10)
    group = f'{item.key}@{round(item.start / 60)}'
    check(until(lambda: group in (p.memory('answered') or {}), 5), 'it counts as answered, so nothing rings a second time')
    p.tap('Done')
    call_over()
    remove(item)


@part('The phone holds its alarm back: the server makes it ring', 'asleep')
def backup() -> None:
    """What some makers do to closed apps. Here nobody listens when the alarm goes off, so only the server's push is left."""
    item = remind('Water the plants', next_minute(200), lead=0, call='At its time')
    time.sleep(4)  # the app tells the server when
    receiver = f'{APP}/expo.modules.deepworkcall.AlarmReceiver'
    p.close_app()
    p.sleep()
    say(sh(f'su 0 pm disable {receiver}').strip())
    try:
        rang = item.hear('call', 'rang push', item.start, 0, more=80)
        check(rang.at - item.start < 65, f'it rang {rang.at - item.start:.0f} s after its time, called by the server')
        p.wait('Answer', timeout=10)
        p.shot('rang-by-push')
        check(p.sees(item.name), f'it says what for: {p.words(200)}')
        p.tap('Decline')
        p.hear(item.log('call', 'declined'), rang.at, 10)
    finally:
        sh(f'su 0 pm enable {receiver}')
        p.wake()
    remove(item)


@part('Added at the last minute: it rings when it starts', 'calls')
def late() -> None:
    """Too late for 30 and 15 minutes before. Nothing on the schedule starts without a call."""
    item = book('Doctor visit', 170, focus=False)
    p.close_app()
    p.sleep()
    rang = item.hear('call', 'rang', item.start, 0)
    on_time(rang, item.start, 'the call')
    on_time(item.hear('start', 'shown', item.start), item.start, 'and "It\'s time"')
    p.wait('Answer', timeout=10)
    p.shot('late-call')
    check(p.sees(item.name), f'it says what for: {p.words(200)}')
    p.tap('Decline')
    p.hear(item.log('call', 'declined'), rang.at, 10)
    p.wake()
    remove(item)


@part('“Call me and tell me my schedule”, said to the assistant', 'calls')
def call_me() -> None:
    evening = book('Evening study', 3 * 3600)
    ask('Call me and tell me my schedule')
    since = p.now()
    check(until(lambda: CALL_SCREEN in p.front(), 30), f'the phone rings by itself, {p.now() - since:.0f} s after the question')
    p.hear(r'^daily_call now-\S+: rang', since - 5, 15)
    p.shot('assistant-rings')
    talking('OK')
    check(shows(evening.name, 6), f'the call shows the plan it reads out: {p.words(400)}')
    p.shot('assistant-call-talking')
    p.tap('OK')
    call_over()
    remove(evening)


@part('A daily call with the schedule, and “call me at …”', 'calls')
def schedule_call() -> None:
    evening = book('Evening study', 3600, lead=0, call=0)
    p.open('deepwork://settings')
    p.press(re.compile('^Daily call'))
    p.wait('When should I call you?')
    daily = next_minute(210)
    set_time(daily)
    check(shows(rf'DeepWork calls you at {hm(daily)}', 8), 'the daily call is confirmed')
    own = remind('Call the dentist', daily + 180, lead=0, call='At its time')
    check(any(a['kind'] == 'daily_call' and a['at'] == daily * 1000 for a in p.plan()), f'the daily call is set on the phone: {stamp(daily)}')
    since = p.now()
    p.close_app()
    p.sleep()

    rang = p.hear(r'^daily_call daily:\S+: rang', since, left(daily))
    on_time(rang, daily, 'the daily call')
    p.wait('Answer', timeout=10)
    p.shot('daily-call-ringing')
    talking('OK', 'Open the plan')
    check(shows(evening.name, 6), f'the call shows the plan it reads out: {p.words(400)}')
    p.shot('daily-call-talking')
    p.tap('OK')
    call_over()

    p.sleep()
    rang = own.hear('call', 'rang', own.start, 0)
    on_time(rang, own.start, 'your own call')
    p.wait('Answer', timeout=10)
    check(p.sees(own.name), f'it says what for: {p.words(200)}')
    p.shot('own-call-ringing')
    talking('Done', 'Again in 10 min')
    p.shot('own-call-talking')
    p.tap('Done')
    call_over()
    p.wake()
    remove(own)
    remove(evening)


@part('The time is up while the app is closed', 'asleep')
def timer_end() -> None:
    evening = book('Evening study', 3600, lead=0, call=0)
    p.open('deepwork://today')
    p.press('Deep work now')
    p.fill('Or type it', '5 min')
    push('Start 5 min')
    p.wait('Pause', timeout=30)
    since = p.now()
    p.shot('timer-running')
    end = first_planned('', 'end')['at'] / 1000
    check(270 < end - since < 305, f'it ends in {end - since:.0f} s')
    check(p.notes(), f'the running timer is in the notifications: {p.notes()}')
    p.close_app()
    p.sleep()
    line = p.hear(r'^end end:\S+: shown', since, left(end))
    on_time(line, end, '"Time\'s up"')
    p.wake()
    p.u2.open_notification()
    time.sleep(1)
    p.shot('time-is-up')
    check(shade_button("Time's up", 'Done'), 'the note has the button "Done"')
    check(told('Marked as done', line.at), 'the phone confirms it')
    close_shade()
    p.open('deepwork://today')
    check(finds(r'^Deep work, .*, Done$'), 'Today shows it as done')
    p.shot('done-on-today')
    remove(evening)


SCREENS = {
    'today': r'^(Deep work now|What is on your schedule\?)$',
    'goals': r"What you're working toward",
    'insights': r'By goal',
    'settings': r'Notifications and calls',
    'schedule': r'.',
    'reminders': r'My reminders',
    'reminder': r'New reminder',
    'commitment': r'Add to your schedule',
    'new-goal': r'.',
    'setup': r'Phone setup',
    'privacy': r'Privacy policy',
    'assistant': r'.',
}


def unlike(a, b) -> float:
    """How different two pictures are, from 0 to 255."""
    return ImageStat.Stat(ImageChops.difference(a, b).convert('L')).mean[0]


def moments(pictures: list) -> tuple[int | None, int | None, int | None]:
    """The pictures in which the logo is up, the layers behind it begin to open, and the app is open."""
    def at(x, across: float) -> tuple[int, int, int]:
        return x.getpixel((round(x.width * across), round(x.height * 0.5)))

    def near(a: tuple[int, int, int], b: tuple[int, int, int]) -> bool:
        return max(abs(i - j) for i, j in zip(a, b)) < 24

    def when(which: Callable, after: int | None = -1) -> int | None:
        return None if after is None else next((i for i, x in enumerate(pictures) if i > after and which(x)), None)

    first = when(lambda x: near(at(x, 0.025), KILN))  # in the margin, beside every card
    begun = when(lambda x: not near(at(x, 0.28), KILN), first)  # between the logo and the edge
    return first, begun, when(lambda x: any(near(at(x, 0.025), page) for page in PAGES), begun)


def page_is_empty(pictures: list, there: int) -> int:
    """For how many pictures after the logo is gone hardly anything can be read on the page."""
    nothing = Image.new('RGB', pictures[-1].size, pictures[-1].getpixel((round(pictures[-1].width * 0.025), round(pictures[-1].height * 0.5))))
    full = unlike(pictures[-1], nothing)
    return next(i for i, x in enumerate(pictures[there:]) if unlike(x, nothing) > full * 0.6)


def longest_stop(pictures: list) -> int:
    """The most pictures in a row that are all the same."""
    def middle(x):
        return x.crop((round(x.width * 0.2), round(x.height * 0.42), round(x.width * 0.8), round(x.height * 0.58)))

    moves = [unlike(a, b) > 0.15 or unlike(middle(a), middle(b)) > 0.4 for a, b in zip(pictures, pictures[1:])]
    line = ''.join('x' if m else '.' for m in moves)
    say(f'movement, picture by picture: {line}')
    return max(map(len, line.split('x')), default=0)


@part('The starting animation, filmed', 'life')
def film() -> None:
    p.close_app()
    # opened by hand from the list of all apps: only then Android shows its own picture of the logo first
    sh(f'input swipe {p.width // 2} {int(p.height * 0.85)} {p.width // 2} {int(p.height * 0.25)} 250')
    icon = until(lambda: p.find('DeepWork'), 8, 0.5)
    if not icon:
        say(f'the icon is not in the list of apps, so it is opened without it. On screen: {p.words()}')
    pictures = p.film(20, lambda: p.tap_at(*icon.middle) if icon else p.launch())
    first, begun, there = moments(pictures)
    if first is None or begun is None or there is None:
        p.sheet('start-film', pictures[::3])
        check(first is not None, 'it starts in the colour of the logo')
        check(False, 'the app opens while the film runs')
        return
    p.sheet('start-film', pictures[max(0, first - 2) : first + 2] + pictures[max(first + 2, begun - 6) : there + 8])
    check(True, f'it starts in the colour of the logo, which moves {(begun - first) / 15:.1f} s later')
    check((there - first) / 15 < 12, f'the app is open {(there - first) / 15:.1f} s after the logo came up, {(there - begun) / 15:.1f} s after it began to move')
    gap = page_is_empty(pictures, there)
    check(gap < 6, f'its page is not empty by then: the words are there {gap / 15:.2f} s later')
    still = longest_stop(pictures[begun : there + 1])
    check(still < 10, f'on the way there the picture never stands still for longer than {still / 15:.2f} s')
    check(shows(re.compile('^(Good (morning|afternoon|evening)|What is on your schedule)')), 'and it is the page of today')


@part('Every screen by its link', 'life')
def screens() -> None:
    for name, sign in SCREENS.items():
        since = p.now()
        p.open(f'deepwork://{name}')
        found = until(lambda: p.sees(words(sign), app=APP), 15)
        time.sleep(1)
        p.shot(f'screen-{name}')
        bad = p.crashes(since)
        check(found and not bad and APP in p.front(), f'{name}{": " + "; ".join(bad) if bad else ""}')


GOAL = 'Learn to write unit tests'
SLOT = re.compile(r'^\w{3} (\d+ \w{3} \d+:\d\d [AP]M), ')  # a free time: "Thu 24 Dec 8:00 PM, Evening is open"


# What these parts put on the schedule must not ring in the middle of the next ones.


def far_off(*hours: int) -> int:
    """The first of these hours of the day that is over today, or still a while away."""
    hour = local(p.now()).tm_hour
    return next(h for h in hours if h < hour or h >= hour + 4)


def set_hour(hour: int) -> None:
    """The start in a form, typed the way people write it: 7 pm."""
    half = 'AM' if hour < 12 else 'PM'
    p.press(re.compile('^Starts '), down=False)
    p.fill('Type it', f'{hour % 12 or 12} {half.lower()}')
    p.tap(f'Use {hour % 12 or 12}:00 {half}')
    p.gone('Type it')


def not_yet_booked(seconds: float) -> float:
    """So many seconds from now or later: an hour in which nothing is on the schedule."""
    def utc(text: str) -> float:
        return datetime.fromisoformat(text.replace('Z', '+00:00')).timestamp()

    busy = [(utc(b['starts_at']), utc(b['ends_at'])) for b in p.saved('state')['state']['blocks'] if b['status'] not in ('cancelled', 'skipped', 'done')]
    while any(a < p.now() + seconds + 3700 and b > p.now() + seconds for a, b in busy):
        seconds += 1800
    return seconds


def take_the_latest() -> None:
    """Taps the latest of the free times on the screen."""
    p.wait('Free times', timeout=20)
    p.wait(SLOT, timeout=25)
    time.sleep(0.5)
    free = [n for n in p.nodes() if n.clickable and n.says(SLOT)]
    say('free times: ' + ' | '.join(str(n) for n in free))
    today = local(p.now())

    def when(node: Node) -> tuple:
        t = time.strptime(SLOT.search(' '.join(str(node).split()))[1], '%d %b %I:%M %p')
        return (t.tm_mon < today.tm_mon, *t[1:5])  # January comes after December

    p.tap_at(*max(free, key=when).middle)
    time.sleep(0.6)


@part('It opens where you want it: from the icon, from a note, after Back, and with larger text', 'life')
def opened() -> None:
    item = book('Read chapter one', not_yet_booked(6 * 3600), focus=False)
    page, today = f'deepwork://item/{item.key}', re.compile('^Good (morning|afternoon|evening)')

    def buttons_work(when: str) -> None:
        p.wait(today, timeout=20)
        p.press('Set a reminder')
        check(shows('^New reminder$', 10), f'{when}: the buttons open their pages')
        p.back()

    p.open(page)
    check(shows(f'^{item.name}$', 20), 'a link opens its page')
    p.close_app()
    p.launch()
    check(shows(today, 20), f'cleared out of memory and opened from its icon, it starts on the page of today: {p.words(160)}')
    p.close_app()
    p.open('deepwork://insights')
    check(shows(SCREENS['insights'], 20), f'and with another link on that page: {p.words(160)}')
    p.open('deepwork://today')
    p.leave()
    check(p.alive(), 'left with Back, the app stays in memory')
    p.open(page)
    check(shows(f'^{item.name}$', 20), f'a note then opens its page: {p.words(160)}')
    p.leave()
    p.launch()
    buttons_work('left with Back and opened again')
    try:
        sh('settings put system font_scale 1.15')
        time.sleep(4)
        p.open('deepwork://today')
        buttons_work('with larger text, changed while it is open')
        p.shot('larger-text')
    finally:
        sh('settings put system font_scale 1.0')
        time.sleep(4)
    p.open('deepwork://today')
    buttons_work('and back to the usual size')
    remove(item)


@part('A goal, from the first idea to its page', 'life')
def goal() -> None:
    p.open('deepwork://new-goal')
    p.wait('What do you want to finish?', timeout=30)
    p.fill('Goal', GOAL)
    p.fill('Why it matters · optional', 'So my next project does not break')
    p.shot('goal-1')
    push('Continue')
    p.wait('When do you start, and when is it due?')
    p.press('In 2 weeks')
    p.shot('goal-2')
    push('Continue')
    p.wait('Break it into milestones')
    drafted = p.wait('Drafted from your goal and deadline', 'Write your own steps, or try the draft again', timeout=75)
    check(str(drafted).startswith('Drafted'), f'the AI drafts the steps: {drafted}')
    steps = [n.text for n in p.nodes() if n.kind == 'EditText']
    check(len(steps) >= 3, f'{len(steps)} steps, the first: "{steps[0] if steps else ""}"')
    p.shot('goal-3')
    push('Continue')
    p.wait('Set your rhythm')
    set_hour(far_off(21, 12))
    time.sleep(1.5)
    p.shot('goal-4')
    push('Create goal')
    p.wait('Edit goal', timeout=30)
    time.sleep(1)
    p.shot('goal-page')
    starts = {a['starts_at'] for a in p.plan() if a['kind'] == 'start' and GOAL in a['title']}
    calls = {a['starts_at'] for a in p.plan() if a['kind'] == 'call' and a['title'] == GOAL}
    check(len(starts) >= 5 and calls == starts, f'{len(starts)} sessions, {len(calls)} of them with a call, are set on the phone for the next two weeks')
    booked = p.saved('state')['state']
    p.open(f"deepwork://goal/session/{booked['goals'][0]['id']}")
    take_the_latest()
    p.shot('goal-session')
    p.tap(re.compile(r'^Add \w{3} \d'))
    check(until(lambda: len({a['starts_at'] for a in p.plan() if a['kind'] == 'start' and GOAL in a['title']}) == len(starts) + 1, 25), 'one more session can be added, and the phone follows')
    p.shot('goal-session-added')
    p.open(f"deepwork://goal/{booked['goals'][0]['id']}")
    p.wait('Edit goal', timeout=20)
    p.tap('Edit goal')
    time.sleep(2)
    p.shot('goal-edit')
    p.back()


@part('Something every week: a clash, a change, and its end', 'life')
def commitment() -> None:
    today, tomorrow = local(p.now()), local(p.now() + 86400)
    p.open('deepwork://commitment')
    p.wait('Add to your schedule', timeout=30)
    p.fill('Name', 'Evening class')
    p.press(time.strftime('%A', tomorrow))
    p.press(time.strftime('%A', today))
    hour = far_off(18, 9)
    set_hour(hour)
    check(finds('^No clash'), f'it is free: {p.words(300)}')
    p.shot('commitment-weekly')
    push('Add to schedule')
    check(shows('^Evening class added'), 'it is saved')

    p.open(f"deepwork://commitment?date={time.strftime('%Y-%m-%d', tomorrow)}")
    p.wait('Add to your schedule', timeout=30)
    p.fill('Name', 'Dinner with friends')
    set_hour(hour)
    clash = finds('^That time is taken')
    check(clash and 'Evening class' in str(clash), f'the same time again: {clash}')
    check(p.sees('Pick a free time to save'), 'and it can not be saved')
    p.shot('commitment-clash')
    set_hour(hour + 1)
    check(finds('^No clash'), 'an hour later is free')
    push('Add to schedule')
    check(shows('^Dinner with friends added'), 'and is saved')

    p.open(f"deepwork://item/{first_planned('Evening class')['block_id']}")
    p.press('Edit every week')
    p.wait('Edit schedule')
    set_hour(hour - 1)
    push('Save changes')
    check(shows('^Evening class saved'), 'a new time is saved')
    follows = until(lambda: local(first_planned('Evening class')['starts_at'] / 1000).tm_hour == hour - 1, 15)
    check(follows, 'and the phone follows it')
    p.open('deepwork://schedule')
    time.sleep(1.5)
    p.shot('schedule-with-commitments')
    p.open(f"deepwork://item/{first_planned('Evening class')['block_id']}")
    p.press('Delete every week')
    time.sleep(0.8)
    p.shot('commitment-delete')
    p.tap('Delete')
    gone = until(lambda: not any('Evening class' in a['title'] for a in p.plan()), 20)
    check(gone, 'deleting it takes it off the phone too')


@part('Everything about one session', 'life')
def session() -> None:
    item = book('Read chapter three', not_yet_booked(4 * 3600))
    p.open(f'deepwork://item/{item.key}')
    p.wait('Start now', timeout=20)
    p.shot('item-page')
    p.press('10 minutes later')
    check(shows('^Moved 10 minutes'), 'ten minutes later')
    check(until(lambda: item.planned().get('start') == item.start + 600, 10), 'the phone follows it')
    p.press(re.compile(r'^Notification (\d|Off)'))
    p.tap('45 min')
    check(shows('^Changed for this one only'), 'a time of its own for the notification')
    check(until(lambda: item.planned().get('lead') == item.start + 600 - 45 * 60, 10), f"the phone notifies 45 minutes before: {[a['id'] for a in item.alarms()]}")
    p.scroll_to('Note for this one · optional')
    p.fill('Note for this one · optional', 'Start with chapter 3')
    p.press('Save note')
    check(shows('^Note saved'), 'a note')
    p.press('Move to another time', down=False)
    take_the_latest()
    p.shot('item-move')
    p.tap(re.compile(r'^Move to \w{3} \d'))
    check(shows(r'^Moved to \w{3} \d'), 'moved to a free time')
    p.press('Skip it')
    p.wait('Skip this session?')
    p.tap('Too tired')
    p.shot('item-skip')
    p.tap('Skip session')
    check(shows('^Session skipped'), 'skipped with a reason')
    check(until(lambda: 'start' not in item.planned(), 10), 'the phone stays quiet about it')
    p.press('Put it back')
    check(shows('^Back on your schedule'), 'put back')
    check(until(lambda: 'start' in item.planned(), 10), 'and the phone notifies again')
    remove(item)


@part('Deep work now: the timer, a break, ten more minutes, the end', 'life')
def focus() -> None:
    p.open('deepwork://today')
    now = re.compile(r'^(Deep work now$|Want to focus right now\?)')  # the second while nothing is planned at all
    if not finds(now, 30):
        raise Failed(f'no way to start the timer: {p.words()}')
    p.shot('today')
    p.press(now)
    p.tap('25 min')
    p.shot('focus-now')
    push('Start 25 min')
    p.wait('Pause', timeout=30)
    time.sleep(1.5)
    p.shot('timer')
    dark_edges('the timer')
    check(p.notes(), f'the timer is in the notifications: {p.notes()}')
    end = first_planned('', 'end')['at'] / 1000
    p.tap('Pause')
    p.wait('Resume')
    check(p.sees('Paused'), 'a break stops the clock')
    time.sleep(3)
    p.shot('timer-paused')
    p.tap('Resume')
    p.wait('Pause')
    p.tap('10 more minutes')
    more = until(lambda: first_planned('', 'end')['at'] / 1000 - end, 10) or 0
    check(600 <= more <= 660, f'ten more minutes, and the break: the end moves by {more:.0f} s')
    p.open('deepwork://today')
    p.press('Continue')
    p.wait('Pause', timeout=20)
    p.tap('Finish')
    p.wait('Nice work.')
    p.tap('Focused')
    typed = p.write('What did you get done? · optional', 'Two chapters')
    check(typed.lower() == 'two chapters', f'typed on the keyboard, letter by letter: "{typed}"')
    p.shot('finish')
    p.tap(re.compile('^Save'))
    done = until(lambda: next((b for b in p.saved('state')['state']['blocks'] if b['status'] == 'done' and b['note'] == 'Two chapters'), None), 20)
    check(done, f"it is saved: {done and {k: done[k] for k in ('status', 'minutes_done', 'rating', 'note')}}")
    check(until(lambda: not [a for a in p.plan() if a['kind'] == 'end'], 10), 'nothing more rings for it')
    p.open('deepwork://insights')
    time.sleep(2)
    p.shot('insights')


@part('My own reminder, only as a notification', 'life')
def reminder() -> None:
    own = remind('Drink a glass of water', next_minute(110), lead=0, call='Off')
    p.open('deepwork://reminders')
    check(shows(own.name), 'it is in the list')
    p.shot('reminders')
    p.home()
    line = own.hear('start', 'shown', own.start)
    on_time(line, own.start, 'the reminder')
    time.sleep(1)
    p.shot('own-reminder-banner')
    check(shade_button(own.name, 'In 10 min'), 'it has the button "In 10 min"')
    note = told("I'll remind you again at", line.at)
    check(note, f'the phone confirms it: {note}')
    close_shade()
    check(not own.rings(), 'and no call')
    remove(own)


def ask(text: str) -> None:
    """Types something to the assistant."""
    p.open('deepwork://today')
    p.open('deepwork://assistant')
    p.tap('Type instead')
    p.wait('Check my week')
    p.fill(None, text)
    push('Check my week')


@part('The assistant, by typing', 'life', apis=(30,))  # the free AI plan has little room: on one phone
def assistant() -> None:
    p.open('deepwork://assistant')
    time.sleep(2.5)
    p.shot('assistant-listening')
    dark_edges('the listening screen')
    ask('Dentist tomorrow at 9 am for 45 minutes')
    p.wait('Review changes', timeout=60)
    time.sleep(1)
    p.shot('assistant-review')
    say(p.words(500))

    # the conversation goes on while that still waits for a yes
    more = 'Change it, or add something'
    p.fill(more, 'Call me')
    push('Send')
    check(until(lambda: CALL_SCREEN in p.front(), 30), '"Call me" in between: the phone rings')
    p.tap('Decline', timeout=12)
    call_over()
    check(shows('^I found 1 change$'), f'and what waited is still there after the call: {p.words(300)}')
    p.fill(more, 'Make it 10, and remind me to buy milk tomorrow at 5 pm')
    push('Send')
    check(shows('^I found 2 changes$', 60), f'a correction and one more thing go on from it: {p.words(500)}')
    time.sleep(1)
    p.shot('assistant-more')
    p.back()
    check(shows('^Save them before you go\\?$'), f'going back asks first: {p.words(300)}')
    p.shot('assistant-save-first')
    push('Save')
    p.wait('Undo', timeout=30)

    def planned(plan: list[dict]) -> tuple[int | None, dict]:
        dentist = next((local(a['starts_at'] / 1000).tm_hour for a in plan if a['kind'] == 'start' and 'Dentist' in a['title']), None)
        own = [a for a in plan if 'custom:' in a['id'] and not a.get('unless_called')]
        return dentist, {a['id'].split(':')[0]: (a['starts_at'] - a['at']) // 1000 for a in own}

    want = (10, {'lead': 1800, 'call': 900, 'start': 0})
    until(lambda: planned(p.plan()) == want, 5)
    set_for = planned(p.plan())
    p.shot('assistant-saved')
    rings = p.sees(words('^Your phone rings$'))
    p.tap('Undo')
    check(set_for == want, f'the phone is set for the dentist at 10, and for the milk 30 and 15 minutes before and at 5: {set_for}')
    check(rings, 'it said when the phone rings')
    check(shows('^Undone'), 'undo')
    check(until(lambda: planned(p.plan()) == (None, {}), 15), 'takes both off the phone')
    ask('What is on my plan tomorrow?')
    p.wait('Open my week', timeout=60)
    time.sleep(1)
    p.shot('assistant-day')
    dinner = any(r['part'] == 'commitment' for r in RESULTS)
    check(finds('Dinner with friends' if dinner else '^Nothing is planned', 5), f'it lists the day: {p.words(500)}')


def speak(clip: str) -> None:
    """Says one of the recordings in supabase/tests/audio into the phone's microphone."""
    from microphone import Microphone

    say(f'{Microphone().say(clip):.1f} s of sound from {clip}')


@part('A talk during a call: a voice asks for ten minutes more', 'voice')
def talk() -> None:
    item = book('Read a chapter', 170, lead=0, call=1)
    on_time(item.hear('call', 'rang', item.start - 60), item.start - 60, 'the call')
    talking('10 min later')
    listening = p.wait(re.compile('^(Listening… just talk|Please use the buttons)'), timeout=60)
    check('Listening' in str(listening), f'it listens after it has spoken: {listening}')
    p.shot('talk-listening')
    since = p.now()
    speak('call_later_en.m4a')
    heard = until(lambda: p.find(re.compile('^You: ')), 45)
    check(heard and 'later' in str(heard), f'it understood the voice: {heard or p.words(300)}')
    p.shot('talk-heard')
    check(shows('a little later', 20), f'and saved it: {p.words(400)}')
    call_over(60)
    say(f'the call was over {p.now() - since:.0f} s after the first word')
    moved = item.start + 600
    check(until(lambda: item.planned().get('start') == moved, 20), f'the phone is set for {hm(moved)}: {({k: hm(at) for k, at in item.planned().items()})}')
    p.open('deepwork://today')
    check(finds(rf'^{item.name}, {hm(moved)}'), f'and Today shows the new time {hm(moved)}')
    remove(item)


@part('The assistant, by voice in Urdu', 'voice')
def dictate() -> None:
    p.open('deepwork://assistant')
    p.wait(re.compile('^Listening$', re.I), timeout=20)
    time.sleep(1)
    speak('gym_ur.m4a')
    p.wait(re.compile('^(Review changes|One question first)$', re.I), timeout=60)
    time.sleep(1)
    if p.sees(re.compile('^One question first$', re.I)):
        # not sure about the hour it heard: it asks, with the likely ones as buttons
        p.shot('dictated-question')
        say(f'it asks: {p.words(400)}')
        p.tap(re.compile(r'^\D*7(:00)?\D*$'))
        p.wait('Review changes', timeout=60)
    p.shot('dictated')
    check(finds(GYM, 5), f'it understood the voice: {p.words(500)}')
    push('Apply 1 change')
    p.wait('Undo', timeout=30)
    p.shot('dictated-saved')
    gym = until(lambda: next((a for a in p.plan() if a['id'].startswith('start:') and GYM.search(a['title'])), None), 15)
    check(gym and hm(gym['at'] / 1000) == '7:00', f'the phone is set for tomorrow at 7: {gym and time.strftime("%a %H:%M", local(gym["at"] / 1000))}')
    p.tap('Undo')
    check(shows('^Undone'), 'undo')


@part('A call in Roman Urdu: “das minute baad karunga”', 'voice')
def talk_urdu() -> None:
    item = book('Read a chapter', 230, lead=0, call=1)
    p.open('deepwork://settings')
    p.press('Roman Urdu')
    check(until(lambda: any('ka waqt ho gaya' in a['title'] for a in item.alarms()), 20), 'the phone tells it in Roman Urdu from now on')
    on_time(item.hear('call', 'rang', item.start - 60), item.start - 60, 'the call')
    p.tap('Uthayein', timeout=12)
    p.wait('Call khatam', timeout=45)
    listening = p.wait(re.compile('^(Boliye…|Neeche ke button se batayein)'), timeout=60)
    check('Boliye' in str(listening), f'it listens after it has spoken: {listening}')
    p.shot('talk-urdu-listening')
    since = p.now()
    speak('call_later_ur.m4a')
    heard = until(lambda: p.find(re.compile('^Aap: ')), 45)
    # over a phone line "baad" (after) often comes in as "baat": the server takes it for what it is
    check(heard and re.search(r'baad|\b(?:10|d[ae]s) min', str(heard), re.I), f'it understood the voice and writes it in Roman letters: {heard or p.words(300)}')
    p.shot('talk-urdu-heard')
    check(shows('thori der baad', 20), f'and saved it: {p.words(400)}')
    call_over(60)
    say(f'the call was over {p.now() - since:.0f} s after the first word')
    moved = item.start + 600
    check(until(lambda: item.planned().get('start') == moved, 20), f'the phone is set for {hm(moved)}: {({k: hm(at) for k, at in item.planned().items()})}')
    p.open('deepwork://settings')
    p.press('English')
    time.sleep(2)
    remove(item)


def waiting() -> list:
    """Changes the app keeps because the server has not got them yet."""
    return p.saved('outbox') or []


@part('Without internet: open, start, finish, and catch up later', 'life')
def offline() -> None:
    item = book('Tidy up my notes', not_yet_booked(5 * 3600))
    p.internet(False)
    try:
        p.close_app()
        p.launch()
        check(shows('^Deep work now$', 30), 'the app opens with the plan saved on the phone')
        p.shot('offline-today')
        p.open(f'deepwork://item/{item.key}')
        p.press('Start now')
        p.wait('Pause', timeout=20)
        p.shot('offline-timer')
        p.tap('Finish')
        p.wait('Nice work.')
        p.tap(re.compile('^Save'))
        check(shows('^Saved'), 'a session can be started and finished')
        check(len(waiting()) == 2, f'both changes wait on the phone: {[x["action"] for x in waiting()]}')
        p.open('deepwork://commitment')
        p.wait('Add to your schedule', timeout=20)
        p.fill('Name', 'Swimming')
        why = finds('^Your week could not be checked')
        check(why and 'connection' in str(why), f'the form says why: {why}')
        p.shot('offline-commitment')
        push('Add to schedule')
        check(shows("^Can't reach DeepWork", 40), 'and so does saving')
        p.open('deepwork://setup')
        p.press('Test reminder')
        since = p.now()
        check(p.hear(r'^test test-\S+: shown', since, 30), 'reminders come without internet')
    finally:
        p.internet(True)
    back = p.now()
    check(until(lambda: not waiting(), 75, 1), f'back online the open app sends them by itself, after {p.now() - back:.0f} s')
    p.open(f'deepwork://item/{item.key}')
    check(finds('min of deep work$'), f'the session is done: {p.words(200)}')
    p.shot('caught-up')
    MADE.remove(item)


@part('In Roman Urdu', 'life')
def roman_urdu() -> None:
    p.open('deepwork://settings')
    p.press('Roman Urdu')
    time.sleep(3)
    p.shot('urdu-settings')
    p.open('deepwork://setup')
    p.press('Test reminder')
    since = p.now()
    p.hear(r'^test test-\S+: shown', since, 30)
    p.u2.open_notification()
    check(shows('^Aap ke reminders aise aayenge', 8), 'the reminder is in Roman Urdu')
    p.shot('urdu-reminder')
    close_shade()
    p.press('Test call')
    since = p.now()
    p.sleep()
    p.hear(r'^test test-\S+: rang', since, 40)
    p.wait('Uthayein', timeout=10)
    p.shot('urdu-ringing')
    p.tap('Uthayein')
    p.wait('Call khatam', timeout=45)
    time.sleep(1)
    p.shot('urdu-talking')
    check(p.sees('Theek hai'), f'the call is in Roman Urdu: {p.words(300)}')
    p.tap('Theek hai')
    call_over()
    p.wake()
    p.open('deepwork://settings')
    p.press('English')
    time.sleep(2)


@part('The dark theme', 'life')
def dark() -> None:
    p.open('deepwork://settings')
    p.press('Dark')
    time.sleep(1.5)
    for name in ('settings', 'today', 'goals', 'insights', 'schedule', 'reminders', 'commitment'):
        p.open(f'deepwork://{name}')
        time.sleep(1)
        p.hide_keyboard()
        p.shot(f'dark-{name}')
        dark_edges(name)
    p.open('deepwork://settings')
    p.press('Auto')
    time.sleep(1)


@part('Deleting the account')
def tidy() -> None:
    delete_account()
    check(until(lambda: not p.notes(), 5), 'no reminders are left on the phone')


# ----- all of it -----------------------------------------------------------------------------


def chosen(group: str, api: int, only: str) -> list[str]:
    """The parts of this group to run between the first start and the clean-up."""
    names = {x for x in re.split(r'[\s,]+', only) if x}
    if unknown := names - {x.name for x in PARTS if x.group}:
        raise SystemExit(f"There is no part {', '.join(sorted(unknown))}. There are: {', '.join(x.name for x in PARTS if x.group)}")
    return [
        x.name for x in PARTS
        if x.group and x.group == (group or x.group) and (not x.apis or api in x.apis) and (x.name in names if names else x.group != 'published')
    ]


def start_over() -> None:
    """A part broke off half way: out of whatever is open, and nothing left that could ring in the next one."""
    p.wake()
    close_shade()
    if CALL_SCREEN in p.front():
        button = p.find(re.compile('^(End call|Decline|Call khatam|Kaat dein)$'))
        if button:
            p.tap_at(*button.middle)
            time.sleep(2)
    for _ in range(8):
        if 'MainActivity' not in p.front():
            break
        p.back()
    p.launch()
    for a in p.plan():
        # saved, but it broke off before anyone took note of it
        key = (a.get('group') or '').rsplit('@', 1)[0]
        if a['id'].startswith('start:') and a['at'] / 1000 < p.now() + 5400 and key not in [x.key for x in MADE]:
            MADE.append(Item(a['title'].removeprefix("It's time: "), a['at'] / 1000, None, None, key, p.now()))
    for item in list(MADE):
        try:
            remove(item)
        except Failed as e:
            say(f'"{item.name}" is still there: {e}')


def main() -> int:
    global p, shop, new_app
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument('--apk')
    args.add_argument('--out', default='out')
    args.add_argument('--old', default='', help='an older DeepWork that looks for updates at releases.py, for the part "update"')
    args.add_argument('--group', default='', help='usual, calls, asleep, voice, update, old, life or published (default: all but the last one on this phone)')
    args.add_argument('--only', default='', help='parts to run between the first start and the clean-up, separated by commas')
    args.add_argument('--message', default='', help='a commit message: "[phone: missed, restart]" in it chooses parts too')
    args.add_argument('--matrix', default='', metavar='30,34', help='only prints which groups to run on these Androids, as JSON')
    given = args.parse_args()
    asked = re.search(r'\[phone:([\w\s,]+)\]', given.message)
    only = given.only or (asked[1] if asked else '')
    if given.matrix:
        groups = dict.fromkeys(x.group for x in PARTS if x.group)
        print(json.dumps([{'api': int(api), 'group': g} for api in given.matrix.split(',') for g in groups if chosen(g, int(api), only)]))
        return 0

    out = Path(given.out)
    p = Phone(out)
    names = {'start', *chosen(given.group, p.api, only), 'tidy'}
    new_app = Path(given.apk)
    if 'update' in names and given.old:
        shop = Releases(new_app, out / 'release')
    names -= set() if shop else {'update'}
    print(f"Android {sh('getprop ro.build.version.release').strip()} (API {p.api}), {p.width}x{p.height}, {sh('getprop ro.product.model').strip()}, {sh('date').strip()}", flush=True)
    adb('install', '-r', given.old if shop else given.apk, timeout=240)
    say(re.sub(r'\s+', ' ', sh(f"dumpsys package {APP} | grep -E 'versionName|versionCode' | head -2")))
    sh('settings put system screen_off_timeout 1800000')  # it goes off when a scenario says so

    began = p.now()
    for name, title, fn in [(x.name, x.title, x.run) for x in PARTS if x.name in names]:
        p.wake()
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
            if name not in ('start', 'tidy'):
                try:
                    start_over()
                except Exception as again:
                    say(f'could not start over: {again}')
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
