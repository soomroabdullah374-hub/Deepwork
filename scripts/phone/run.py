#!/usr/bin/env python3
"""Uses DeepWork on a virtual phone the way a person does, and checks what it promises.

    python3 scripts/phone/run.py --apk deepwork.apk --out out [--group calls] [--only test_call,missed]

The groups run on phones of their own, side by side: "calls" (calls in every situation),
"asleep" (the app closed, the phone locked, sleeping or restarted) and "life" (everyday use:
goals, the schedule, the timer, the assistant, no internet, Roman Urdu).

It talks to the real server, with an account the app makes for itself. The last part deletes
that account through the app's own settings. Pictures and logs land in the output folder.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
import traceback
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from phone import APP, SYSTEM_UI, Failed, Line, Node, Phone, adb, sh, until

p: Phone
RESULTS: list[dict] = []
CALL_SCREEN = 'CallActivity'
KARACHI = 5 * 3600  # the time zone of the virtual phone


@dataclass
class Part:
    name: str
    title: str
    group: str  # empty: in every group (the first start and the clean-up)
    apis: tuple[int, ...]  # empty: on every Android
    run: Callable[[], None]


PARTS: list[Part] = []


def part(title: str, group: str = '', apis: tuple[int, ...] = ()):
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
    return re.compile(what) if isinstance(what, str) else what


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
    """Something on the calendar, made through the app's own form."""

    name: str
    start: float
    lead: int
    call: int
    block: str
    since: float

    def log(self, kind: str, what: str) -> str:
        """Matches the line the ringing engine logs about it."""
        return rf'^{kind} \S*{self.block}\S*: {what}'

    def hear(self, kind: str, what: str, due: float, more: float = 45) -> Line:
        return p.hear(self.log(kind, what), self.since, left(due, more))

    def planned(self) -> dict[str, float]:
        """When the phone will do what for it."""
        return {a['kind']: a['at'] / 1000 for a in p.plan() if a.get('block_id') == self.block}


def set_time(at: float) -> None:
    """In the open sheet: types the time and takes it."""
    p.fill('Type it', time.strftime('%H:%M', local(at)))
    p.tap(re.compile(rf'^Use {hm(at)}'))
    p.gone('Type it')


def set_minutes(tile: str, minutes: int) -> None:
    """The reminder and call tiles: so long before, or off."""
    p.press(re.compile(rf'^{tile} (\d|Off)'))
    p.wait('Or type it')
    if minutes:
        p.fill('Or type it', f'{minutes} min')
        p.tap(f'Use {minutes} min')
    else:
        p.tap('Off')
    p.gone('Or type it')


def book(name: str, start_in: float, lead: int, call: int, focus: bool = True) -> Item:
    """Puts something on the calendar that starts in about so many seconds."""
    since = p.now()
    p.open(f"deepwork://commitment?date={time.strftime('%Y-%m-%d', local(since + start_in + 60))}")
    p.wait('Add a commitment', timeout=30)
    p.fill('Name', name)
    if focus:
        p.press('Deep work with a timer')
    p.press(re.compile('^Starts '))
    p.wait('When does it start?')
    start = next_minute(start_in)
    set_time(start)
    set_minutes('Reminder', lead)
    set_minutes('Call', call)
    if not finds('^No clash'):
        raise Failed(f'"{name}" can not be saved. On screen: {p.words()}')
    push('Save commitment')
    p.gone('Save commitment', timeout=30)
    mine = until(lambda: next((a for a in p.plan() if name in a['title'] and a.get('starts_at') == start * 1000), None), 20)
    if not mine:
        raise Failed(f'"{name}" was saved but the phone plans nothing for it')
    item = Item(name, start, lead, call, mine['block_id'], since)
    planned = item.planned()
    wanted = {'start': start, **({'lead': start - lead * 60} if lead else {}), **({'call': start - call * 60} if call else {})}
    armed = p.memory('armed') or {}
    set_on_phone = all(any(item.block in x and x.startswith(f'{kind}:') for x in armed) for kind in wanted)
    check(
        all(abs(planned.get(k, 0) - at) < 1 for k, at in wanted.items()) and set_on_phone,
        f'"{name}" is set on the phone: ' + ', '.join(f'{k} {stamp(at)}' for k, at in sorted(planned.items(), key=lambda x: x[1])),
    )
    return item


def remove(item: Item) -> None:
    """Deletes it again, so that nothing more comes for it."""
    p.open(f'deepwork://item/{item.block}')
    p.press('Delete it')
    p.tap('Delete')
    gone = until(lambda: not item.planned(), 20)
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


def shade_button(title: str, button: str) -> bool:
    """Opens the notifications and presses a button on the one with this title."""
    p.u2.open_notification()
    want = re.compile(f'^{re.escape(button)}$', re.I)
    if not until(lambda: p.sees(re.compile(re.escape(title))), 8):
        return False
    if not p.sees(want):
        # folded: its arrow is the one closest to the title
        nodes = p.nodes()
        head = p.find(re.compile(re.escape(title)), nodes=nodes)
        arrows = [n for n in nodes if 'expand_button' in n.id or n.label.lower() == 'expand']
        if head and arrows:
            p.tap_at(*min(arrows, key=lambda n: abs(n.middle[1] - head.middle[1])).middle)
            time.sleep(1)
    if not until(lambda: p.sees(want), 5):
        return False
    p.tap(want)
    return True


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
    over = p.words(system=True)
    check('calling' not in over, f'no banner lies over it ({over[:120]})')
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
    over = p.words(system=True)
    check('calling' not in over, f'no banner lies over it ({over[:120]})')
    p.tap('Decline')
    p.hear(r'^test test-\S+: declined', since, 10)
    check(until(lambda: CALL_SCREEN not in p.front(), 8), 'Decline closes it')


@part('A session comes up: app closed, phone locked with a PIN and asleep', 'asleep')
def locked() -> None:
    item = book('Physics revision', 270, lead=3, call=1)
    p.shot('booked')
    sh('locksettings set-pin 1234')
    try:
        p.close_app()
        say(f'Doze: {p.doze()}')
        check(p.locked() and not p.awake(), 'the phone is locked and its screen is off')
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
        item.hear('call', 'ended', p.now(), 5)
        check(p.locked(), 'the phone is still locked after the call')
        p.shot('locked-after')
    finally:
        p.undoze()
        p.wake('1234')
        sh('locksettings clear --old 1234')
        p.wake()
    moved = item.start + 600
    p.open('deepwork://today')
    check(finds(rf'^{item.name}, {hm(moved)}'), f'Today shows the new time {hm(moved)}')
    p.shot('moved-by-the-call')
    check(abs(item.planned().get('start', 0) - moved) < 1, 'and the phone is set for the new time')
    remove(item)


@part('Nobody answers: a missed call, and a second one after five minutes', 'calls')
def missed() -> None:
    item = book('Gym', 170, lead=0, call=1, focus=False)
    p.close_app()
    p.sleep()
    rang = item.hear('call', 'rang', item.start - 60)
    on_time(rang, item.start - 60, 'the call')
    gone = p.hear(item.log('call', 'missed'), rang.at, 75)
    check(45 < gone.at - rang.at < 60, f'it rings for {gone.at - rang.at:.0f} s')
    p.wake()
    check(until(lambda: 'Missed call from DeepWork' in p.notes(), 5), f'a note says so: {p.notes()}')
    p.u2.open_notification()
    check(shows(r"I'll call again in 5 minutes"), 'it says that it calls again in 5 minutes')
    p.shot('missed-call-note')
    close_shade()
    start = item.hear('start', 'shown', item.start)
    on_time(start, item.start, '"It\'s time" at the start')
    p.sleep()
    again = p.hear(item.log('call', 'rang'), gone.at + 20, 330)
    check(285 < again.at - gone.at < 315, f'the second call comes {again.at - gone.at:.0f} s after the first one ended')
    p.wait('Decline', timeout=10)
    p.shot('second-call')
    p.tap('Decline')
    p.hear(item.log('call', 'declined'), again.at, 10)
    p.wake()
    p.u2.open_notification()
    p.tap(re.compile("^It's time: Gym"))
    check(shows('^Gym$', 40) and finds('^This commitment$'), f'tapping a note opens the closed app on the right page: {p.words(200)}')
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
    there = until(lambda: f'start:{item.block}@{round(moved / 60)}' in [a['id'] for a in p.plan()], 60, 1)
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


@part('Calls that tell the schedule, and “call me at …”', 'calls')
def schedule_call() -> None:
    evening = book('Evening study', 3600, lead=0, call=0)
    p.open('deepwork://settings')
    p.press(re.compile('^Daily call'))
    p.wait('When should I call you?')
    daily = next_minute(190)
    set_time(daily)
    check(shows(rf'DeepWork calls you at {hm(daily)}', 8), 'the daily call is confirmed')
    p.open('deepwork://reminder')
    p.wait('New reminder', timeout=20)
    p.fill('What', 'Call the dentist')
    p.tap('Call me')
    p.press(re.compile('^Time '))
    p.wait('At what time?')
    own = daily + 180
    set_time(own)
    p.shot('own-reminder')
    push('Set reminder')
    p.gone('Set reminder', timeout=25)
    kinds = until(lambda: {a['kind']: a['at'] / 1000 for a in p.plan() if a['kind'] in ('daily_call', 'custom_call') and a['at'] / 1000 in (daily, own)}, 15) or {}
    check(kinds == {'daily_call': daily, 'custom_call': own}, 'both calls are set on the phone: ' + ', '.join(f'{k} {stamp(v)}' for k, v in kinds.items()))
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
    rang = p.hear(r'^custom_call custom:\S+: rang', since, left(own))
    on_time(rang, own, 'your own call')
    p.wait('Answer', timeout=10)
    check(p.sees('Call the dentist'), f'it says what for: {p.words(200)}')
    p.shot('own-call-ringing')
    talking('Done', 'Again in 10 min')
    p.shot('own-call-talking')
    p.tap('Done')
    call_over()
    p.wake()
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
    'today': r'^(Deep work now|Your first goal starts here\.)$',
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


@part('Every screen by its link', 'life')
def screens() -> None:
    for name, sign in SCREENS.items():
        since = p.now()
        p.open(f'deepwork://{name}')
        found = until(lambda: p.sees(re.compile(sign), app=APP), 15)
        time.sleep(1)
        p.shot(f'screen-{name}')
        bad = p.crashes(since)
        check(found and not bad and APP in p.front(), f'{name}{": " + "; ".join(bad) if bad else ""}')


GOAL = 'Learn to write unit tests'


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
    time.sleep(1.5)
    p.shot('goal-4')
    push('Create goal')
    p.wait('Edit goal', timeout=30)
    time.sleep(1)
    p.shot('goal-page')
    starts = {a['starts_at'] for a in p.plan() if a['kind'] == 'start' and GOAL in a['title']}
    calls = [a for a in p.plan() if a['kind'] == 'call' and a['title'] == GOAL]
    check(len(starts) >= 5 and len(calls) == len(starts), f'{len(starts)} sessions with {len(calls)} calls are set on the phone for the next two weeks')
    p.tap('Edit goal')
    time.sleep(2)
    p.shot('goal-edit')
    p.back()


@part('A commitment every week: a clash, a change, and its end', 'life')
def commitment() -> None:
    today, tomorrow = local(p.now()), local(p.now() + 86400)
    p.open('deepwork://commitment')
    p.wait('Add a commitment', timeout=30)
    p.fill('Name', 'Evening class')
    p.press(time.strftime('%A', tomorrow))
    p.press(time.strftime('%A', today))
    check(finds('^No clash'), f'it is free: {p.words(300)}')
    p.shot('commitment-weekly')
    push('Save commitment')
    check(shows('^Evening class added'), 'it is saved')

    p.open(f"deepwork://commitment?date={time.strftime('%Y-%m-%d', tomorrow)}")
    p.wait('Add a commitment', timeout=30)
    p.fill('Name', 'Dinner with friends')
    clash = finds('^That time is taken')
    check(clash and 'Evening class' in str(clash), f'the same time again: {clash}')
    check(p.sees('Pick a free time to save'), 'and it can not be saved')
    p.shot('commitment-clash')
    p.press(re.compile('^Starts '), down=False)
    p.fill('Type it', '7 pm')
    p.tap('Use 7:00 PM')
    p.gone('Type it')
    check(finds('^No clash'), 'an hour later is free')
    push('Save commitment')
    check(shows('^Dinner with friends added'), 'and is saved')

    p.open(f"deepwork://item/{first_planned('Evening class')['block_id']}")
    p.press('Edit every week')
    p.wait('Edit commitment')
    p.press(re.compile('^Starts '))
    p.fill('Type it', '17:00')
    p.tap('Use 5:00 PM')
    p.gone('Type it')
    push('Save changes')
    check(shows('^Commitment updated'), 'a new time is saved')
    follows = until(lambda: local(first_planned('Evening class')['starts_at'] / 1000).tm_hour == 17, 15)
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
    first = first_planned(GOAL)
    block, start = first['block_id'], first['starts_at'] / 1000

    def planned(kind: str) -> list[str]:
        return [a['id'] for a in p.plan() if a['kind'] == kind and a.get('block_id') == block]

    p.open(f'deepwork://item/{block}')
    p.wait('Start now', timeout=20)
    p.shot('item-page')
    p.press('10 minutes later')
    check(shows('^Moved 10 minutes'), 'ten minutes later')
    check(until(lambda: planned('start') == [f'start:{block}@{round(start / 60) + 10}'], 10), 'the phone follows it')
    p.press(re.compile(r'^Reminder (\d|Off)'))
    p.tap('15 min')
    check(shows('^Changed for this one only'), 'a reminder time of its own')
    check(until(lambda: planned('lead') and planned('lead')[0].endswith(':15'), 10), f'the phone reminds 15 minutes before: {planned("lead")}')
    p.scroll_to('Note for this one · optional')
    p.fill('Note for this one · optional', 'Start with chapter 3')
    p.press('Save note')
    check(shows('^Note saved'), 'a note')
    p.press('Move to another time', down=False)
    p.wait('Free times')
    slot = re.compile(r'^\w{3} \d+ \w{3} .*, ')
    p.wait(slot, timeout=25)
    time.sleep(0.5)
    free = [n for n in p.nodes() if n.clickable and n.says(slot)]
    say('free times: ' + ' | '.join(str(n) for n in free))
    p.tap_at(*max(free, key=lambda n: n.box[1]).middle)
    p.shot('item-move')
    p.tap(re.compile(r'^Move to \w{3} \d'))
    check(shows(r'^Moved to \w{3} \d'), 'moved to a free time')
    p.press('Skip it')
    p.wait('Skip this session?')
    p.tap('Too tired')
    p.shot('item-skip')
    p.tap('Skip session')
    check(shows('^Session skipped'), 'skipped with a reason')
    check(until(lambda: not planned('start'), 10), 'the phone stays quiet about it')
    p.press('Put it back')
    check(shows('^Back on your schedule'), 'put back')
    check(until(lambda: planned('start'), 10), 'and the phone reminds again')


@part('Deep work now: the timer, a break, ten more minutes, the end', 'life')
def focus() -> None:
    p.open('deepwork://today')
    p.wait('Deep work now', timeout=30)
    time.sleep(1)
    p.shot('today')
    p.press('Deep work now')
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
    p.fill('What did you get done? · optional', 'Two chapters')
    p.shot('finish')
    p.tap(re.compile('^Save'))
    check(shows('^Saved'), 'it is saved')
    check(until(lambda: not [a for a in p.plan() if a['kind'] == 'end'], 10), 'nothing more rings for it')
    p.open('deepwork://insights')
    time.sleep(2)
    p.shot('insights')


@part('My own reminder, as a note', 'life')
def reminder() -> None:
    p.open('deepwork://reminder')
    p.wait('New reminder', timeout=20)
    p.fill('What', 'Drink a glass of water')
    p.tap('Send a note')
    p.press(re.compile('^Time '))
    at = next_minute(80)
    set_time(at)
    since = p.now()
    push('Set reminder')
    p.gone('Set reminder', timeout=25)
    p.open('deepwork://reminders')
    check(shows('Drink a glass of water'), 'it is in the list')
    p.shot('reminders')
    p.home()
    line = p.hear(r'^custom custom:\S+: shown', since, left(at))
    on_time(line, at, 'the reminder')
    time.sleep(1)
    p.shot('own-reminder-banner')
    check(shade_button('Drink a glass of water', 'In 10 min'), 'it has the button "In 10 min"')
    note = told("I'll remind you again at", line.at)
    check(note, f'the phone confirms it: {note}')
    close_shade()


@part('The assistant, by typing', 'life', apis=(30,))
def assistant() -> None:
    def ask(text: str) -> None:
        p.open('deepwork://today')
        p.open('deepwork://assistant')
        p.tap('Type instead')
        p.wait('Check my week')
        p.fill(None, text)
        push('Check my week')

    p.open('deepwork://assistant')
    time.sleep(2.5)
    p.shot('assistant-listening')
    dark_edges('the listening screen')
    ask('Dentist tomorrow at 9 am for 45 minutes')
    p.wait('Review changes', timeout=60)
    time.sleep(1)
    p.shot('assistant-review')
    say(p.words(500))
    push('Apply 1 change')
    p.wait('Undo', timeout=30)
    p.shot('assistant-saved')
    check(p.sees('Your phone rings'), f'it says when the phone rings: {p.words(400)}')
    check(first_planned('Dentist'), 'the phone is set for it')
    p.tap('Undo')
    check(shows('^Undone'), 'undo')
    check(until(lambda: not any('Dentist' in a['title'] for a in p.plan()), 15), 'takes it off the phone')
    ask('What is on my plan tomorrow?')
    p.wait('Open my week', timeout=60)
    time.sleep(1)
    p.shot('assistant-day')
    check(finds('Dinner with friends', 5), f'it lists the day: {p.words(500)}')
    ask('Call me and tell me my schedule')
    since = p.now()
    until(lambda: CALL_SCREEN in p.front() or p.sees('Call me now'), 60)
    if CALL_SCREEN not in p.front():
        p.shot('assistant-call')
        p.tap('Call me now')
    check(until(lambda: CALL_SCREEN in p.front(), 15), '"Call me" makes the phone ring')
    p.hear(r'^daily_call now-\S+: rang', since, 15)
    p.shot('assistant-rings')
    talking('OK')
    p.shot('assistant-call-talking')
    p.tap('OK')
    call_over()


def waiting() -> list:
    """Changes the app keeps because the server has not got them yet."""
    text = sh(f'su 0 cat /data/data/{APP}/files/outbox.json')
    return json.loads(text) if text.startswith('[') else []


@part('Without internet: open, start, finish, and catch up later', 'life')
def offline() -> None:
    block = first_planned(GOAL)['block_id']
    p.internet(False)
    try:
        p.close_app()
        p.launch()
        check(shows('^Deep work now$', 30), 'the app opens with the plan saved on the phone')
        p.shot('offline-today')
        p.open(f'deepwork://item/{block}')
        p.press('Start now')
        p.wait('Pause', timeout=20)
        p.shot('offline-timer')
        p.tap('Finish')
        p.wait('Nice work.')
        p.tap(re.compile('^Save'))
        check(shows('^Saved'), 'a session can be started and finished')
        check(len(waiting()) == 2, f'both changes wait on the phone: {[x["action"] for x in waiting()]}')
        p.open('deepwork://commitment')
        p.wait('Add a commitment', timeout=20)
        p.fill('Name', 'Swimming')
        why = finds('^Your week could not be checked')
        check(why and 'connection' in str(why), f'the form says why: {why}')
        p.shot('offline-commitment')
        push('Save commitment')
        check(shows("^Can't reach DeepWork", 25), 'and so does saving')
        p.open('deepwork://setup')
        p.press('Test reminder')
        since = p.now()
        check(p.hear(r'^test test-\S+: shown', since, 30), 'reminders come without internet')
    finally:
        p.internet(True)
    back = p.now()
    check(until(lambda: not waiting(), 75, 1), f'back online the open app sends them by itself, after {p.now() - back:.0f} s')
    p.open(f'deepwork://item/{block}')
    check(finds('min of deep work$'), f'the session is done: {p.words(200)}')
    p.shot('caught-up')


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
    p.open('deepwork://settings')
    p.press('Delete all my data')
    p.fill('Type DELETE to confirm', 'DELETE')
    p.shot('delete')
    push('Delete everything')
    p.wait('Next', timeout=45)
    check(True, 'the account is gone and the app starts fresh')
    check(until(lambda: not p.notes(), 5), 'no reminders are left on the phone')


# ----- all of it -----------------------------------------------------------------------------


def chosen(group: str, api: int, only: str) -> list[str]:
    """The parts of this group to run between the first start and the clean-up."""
    names = {x for x in re.split(r'[\s,]+', only) if x}
    if unknown := names - {x.name for x in PARTS if x.group}:
        raise SystemExit(f"There is no part {', '.join(sorted(unknown))}. There are: {', '.join(x.name for x in PARTS if x.group)}")
    return [
        x.name for x in PARTS
        if x.group and x.group == (group or x.group) and (not x.apis or api in x.apis) and (not names or x.name in names)
    ]


def main() -> int:
    global p
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument('--apk')
    args.add_argument('--out', default='out')
    args.add_argument('--group', default='', help='calls, asleep or life (default: all of them on this phone)')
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
    print(f"Android {sh('getprop ro.build.version.release').strip()} (API {p.api}), {p.width}x{p.height}, {sh('getprop ro.product.model').strip()}, {sh('date').strip()}", flush=True)
    adb('install', '-r', given.apk, timeout=240)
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
