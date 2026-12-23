"""A virtual phone used from outside, the way a person uses it: look, tap, type, lock, restart.

Everything goes through adb. The screen is read with uiautomator2, because Android's own
"uiautomator dump" gives up on a screen that keeps moving (a ringing call, a running timer).
"""

from __future__ import annotations

import base64
import gzip
import io
import json
import math
import re
import subprocess
import threading
import time
import xml.etree.ElementTree as ET
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import imageio_ffmpeg
import uiautomator2 as u2
from PIL import Image

APP = 'com.deepwork.app'
SYSTEM_UI = 'com.android.systemui'
COVER = 'DeepWork. Show up. Go deep.'
Wanted = str | re.Pattern


class Failed(Exception):
    """Something a person would have seen did not happen."""


def adb(*args: str, timeout: float = 60, check: bool = True) -> str:
    try:
        done = subprocess.run(['adb', *args], capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise Failed(f"adb {' '.join(args)[:120]} gave no answer in {timeout:.0f} s") from None
    out = done.stdout.decode('utf-8', 'replace')
    if check and done.returncode:
        raise Failed(f"adb {' '.join(args)}: {out}{done.stderr.decode('utf-8', 'replace')}".strip())
    return out


def sh(command: str, timeout: float = 60) -> str:
    return adb('shell', command, timeout=timeout, check=False)


@dataclass
class Node:
    text: str
    label: str
    kind: str
    app: str
    id: str
    box: tuple[int, int, int, int]
    clickable: bool
    enabled: bool
    checked: bool
    selected: bool
    focused: bool

    @property
    def middle(self) -> tuple[int, int]:
        left, top, right, bottom = self.box
        return (left + right) // 2, (top + bottom) // 2

    @property
    def area(self) -> int:
        left, top, right, bottom = self.box
        return max(0, right - left) * max(0, bottom - top)

    def says(self, what: Wanted) -> bool:
        words = [' '.join(w.split()) for w in (self.label, self.text) if w]
        if isinstance(what, str):
            return what in words
        return any(what.search(w) for w in words)

    def __str__(self) -> str:
        return self.label or self.text or self.id or self.kind


@dataclass
class Line:
    """One line of the phone's log, with the phone's own clock."""

    at: float
    level: str
    tag: str
    text: str


class Phone:
    def __init__(self, out: Path):
        self.out = out
        out.mkdir(parents=True, exist_ok=True)
        self.lines: list[Line] = []
        self.shots: list[tuple[str, str]] = []
        self.picture: Image.Image | None = None
        self._log: subprocess.Popen | None = None
        self._full: list[subprocess.Popen] = []
        self._u2: u2.Device | None = None
        self.api = int(sh('getprop ro.build.version.sdk').strip() or 0)
        size = re.findall(r'(\d+)x(\d+)', sh('wm size'))[-1]
        self.width, self.height = int(size[0]), int(size[1])
        self.start_logs()

    # ----- the log ---------------------------------------------------------------------------

    def start_logs(self, from_the_start: bool = False) -> None:
        since = [] if from_the_start else ['-T', '1']
        self._log = subprocess.Popen(
            ['adb', 'logcat', '-v', 'epoch', *since, 'DeepWork:V', 'ReactNativeJS:V', 'AndroidRuntime:E', 'libc:F', 'DEBUG:F', 'ActivityManager:E', '*:S'],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        threading.Thread(target=self._read, args=(self._log,), daemon=True).start()
        everything = (self.out / f'logcat-{len(self._full) + 1}.txt').open('wb')
        self._full.append(subprocess.Popen(['adb', 'logcat', '-v', 'threadtime', *since], stdout=everything, stderr=subprocess.DEVNULL))

    def _read(self, source: subprocess.Popen) -> None:
        row = re.compile(r'^\s*(\d+\.\d+)\s+\d+\s+\d+\s+([VDIWEF])\s+(.*?)\s*: ?(.*)$')
        for raw in source.stdout:
            found = row.match(raw.decode('utf-8', 'replace').rstrip())
            if found:
                self.lines.append(Line(float(found[1]), found[2], found[3], found[4]))

    def stop_logs(self) -> None:
        for p in [self._log, *self._full]:
            if p and p.poll() is None:
                p.terminate()
        for f in self.out.glob('logcat-*.txt'):
            with gzip.open(f.with_suffix('.txt.gz'), 'wb') as to:
                to.write(f.read_bytes())
            f.unlink()

    def heard(self, what: str | re.Pattern, since: float = 0, tag: str = 'DeepWork') -> list[Line]:
        look = re.compile(what) if isinstance(what, str) else what
        return [x for x in list(self.lines) if x.at >= since and x.tag == tag and look.search(x.text)]

    def hear(self, what: str | re.Pattern, since: float, timeout: float, tag: str = 'DeepWork') -> Line:
        found = until(lambda: self.heard(what, since, tag), timeout, 0.2)
        if not found:
            raise Failed(f'the phone never logged "{what if isinstance(what, str) else what.pattern}" ({timeout:.0f} s)')
        return found[0]

    def crashes(self, since: float) -> list[str]:
        """Crashes and freezes of the app, and errors of its JavaScript."""
        found = []
        lines = [x for x in list(self.lines) if x.at >= since]
        for i, x in enumerate(lines):
            # everything the same crash wrote, not only its first lines
            stack = [y.text for y in lines[i + 1 : i + 60] if y.tag == x.tag and y.at - x.at < 3]
            after = '\n        '.join(stack[:40])
            if x.tag == 'AndroidRuntime' and 'FATAL EXCEPTION' in x.text and APP in after:
                found.append(f'crash: {after}')
            elif x.tag == 'libc' and 'Fatal signal' in x.text and ('deepwork' in x.text or APP in after):
                found.append(f'crash: {x.text}')
            elif x.tag == 'ActivityManager' and f'ANR in {APP}' in x.text:
                found.append(f'frozen: {after}')
            elif x.tag == 'ReactNativeJS' and x.level == 'E':
                found.append(f'JavaScript: {x.text}')
        return found

    # ----- the screen ------------------------------------------------------------------------

    @property
    def u2(self) -> u2.Device:
        if self._u2 is None:
            self._u2 = u2.connect()
        return self._u2

    def nodes(self) -> list[Node]:
        found = self._look()
        # the emulator's own programs hang now and then and put a dialog over everything; one about DeepWork stays
        hung = next((n for n in found if re.search(r"(isn't responding|keeps stopping|has stopped)$", n.text) and 'DeepWork' not in n.text), None)
        button = hung and next((n for n in found if n.text in ('Close app', 'Wait', 'OK')), None)
        if button:
            print(f'    (closed a dialog of the phone itself: {hung.text})', flush=True)
            self.tap_at(*button.middle)
            time.sleep(1)
            found = self._look()
        return found

    def _look(self) -> list[Node]:
        for attempt in range(3):
            try:
                xml = self.u2.dump_hierarchy(max_depth=150)
                break
            except Exception:
                if attempt == 2:
                    raise
                self._u2 = None
                time.sleep(1)
        found = []
        for e in ET.fromstring(xml).iter('node'):
            box = tuple(int(n) for n in re.findall(r'-?\d+', e.get('bounds', '')))
            if len(box) != 4:
                continue
            found.append(
                Node(
                    text=e.get('text', ''),
                    label=e.get('content-desc', ''),
                    kind=e.get('class', '').split('.')[-1],
                    app=e.get('package', ''),
                    id=e.get('resource-id', ''),
                    box=box,
                    clickable=e.get('clickable') == 'true',
                    enabled=e.get('enabled') == 'true',
                    checked=e.get('checked') == 'true',
                    selected=e.get('selected') == 'true',
                    focused=e.get('focused') == 'true',
                )
            )
        # the starting animation lies over the app: nobody can see or tap what is under it yet
        return [n for n in found if n.label == COVER] or found

    def find(self, what: Wanted, app: str | None = None, nodes: list[Node] | None = None) -> Node | None:
        """What a person would tap: a button with these words before plain text."""
        found = [
            n for n in (nodes if nodes is not None else self.nodes())
            if n.area > 0 and n.says(what) and (app is None or n.app == app) and 0 <= n.middle[1] <= self.height
        ]
        return min(found, key=lambda n: (not n.clickable, n.area), default=None)

    def sees(self, what: Wanted, app: str | None = None) -> bool:
        return self.find(what, app) is not None

    def wait(self, *what: Wanted, timeout: float = 20, app: str | None = None) -> Node:
        """The first of these to show up."""

        def look() -> Node | None:
            nodes = self.nodes()
            return next((n for w in what if (n := self.find(w, app, nodes))), None)

        found = until(look, timeout, 0.4)
        if found is None:
            names = ' or '.join(f'"{w}"' if isinstance(w, str) else f'/{w.pattern}/' for w in what)
            raise Failed(f'{names} did not show up in {timeout:.0f} s. On screen: {self.words()}')
        return found

    def gone(self, what: Wanted, timeout: float = 15) -> None:
        if not until(lambda: not self.sees(what), timeout, 0.4):
            raise Failed(f'"{what}" stayed on screen')

    def words(self, limit: int = 700, system: bool = False) -> str:
        """Everything readable on the screen; with `system` what Android itself shows over it."""
        said: list[str] = []
        for n in self.nodes():
            for w in (n.label, n.text):
                w = ' '.join(w.split())
                if w and w not in said and (n.app == SYSTEM_UI) == system:
                    said.append(w)
        return ' · '.join(said)[:limit]

    def tap(self, what: Wanted, timeout: float = 20, app: str | None = None, settle: float = 0.6) -> Node:
        node = self.wait(what, timeout=timeout, app=app)
        time.sleep(0.25)  # still sliding in: look again where it ended up
        node = self.find(what, app) or node
        self.tap_at(*node.middle)
        time.sleep(settle)
        return node

    def tap_at(self, x: int, y: int) -> None:
        sh(f'input tap {x} {y}')

    def swipe(self, up: float = 0.45) -> None:
        """Moves the page: up > 0 shows what is further down."""
        self.hide_keyboard()  # a finger drawn over its keys would write words
        x, y = self.width // 2, self.height * (0.5 + up / 2)
        sh(f'input swipe {x} {int(y)} {x} {int(y - self.height * up)} 350')
        time.sleep(0.7)

    def scroll_to(self, what: Wanted, tries: int = 12, down: bool = True) -> Node:
        """Brings it into the middle part of the screen, clear of bars at the top and bottom."""
        low, high = self.height * 0.14, self.height * 0.8
        last = None
        for _ in range(tries):
            node = self.find(what)
            if node and low <= node.middle[1] <= high:
                return node
            step = 0.45 if down else -0.45
            if node:
                step = 0.2 if node.middle[1] > high else -0.2
            seen = [(str(n), n.box) for n in self.nodes() if n.app == APP]
            if seen == last:
                if node:
                    return node  # the page ends here
                break
            last = seen
            self.swipe(step)
        node = self.find(what)
        if node:
            return node
        raise Failed(f'"{what if isinstance(what, str) else what.pattern}" is nowhere on this page. On screen: {self.words()}')

    def press(self, what: Wanted, down: bool = True, settle: float = 0.6) -> Node:
        """Scrolls to it and taps it."""
        node = self.scroll_to(what, down=down)
        self.tap_at(*node.middle)
        time.sleep(settle)
        return node

    def field(self, label: Wanted | None = None, timeout: float = 10) -> Node:
        """The text field under this label, or the first one on the screen."""

        def look() -> Node | None:
            nodes = [n for n in self.nodes() if n.app == APP and n.area > 0]
            fields = sorted((n for n in nodes if n.kind == 'EditText'), key=lambda n: n.box[1])
            if label is None:
                return next(iter(fields), None)
            own = next((n for n in fields if n.says(label)), None)
            if own:
                return own
            title = min((n for n in nodes if n.kind != 'EditText' and n.says(label)), key=lambda n: n.area, default=None)
            return next((n for n in fields if title and n.box[1] >= title.box[1]), None)

        found = until(look, timeout, 0.4)
        if not found:
            raise Failed(f'there is no text field "{label}". On screen: {self.words()}')
        return found

    def _focus(self, label: Wanted | None) -> Node:
        """Taps into a field and waits for the keyboard."""
        if label is not None and not self.height * 0.08 < self.field(label).middle[1] < self.height * 0.85:
            self.scroll_to(label)
        field = self.field(label)
        self.tap_at(*field.middle)
        until(self.keyboard, 4, 0.3)
        return field

    def holds(self, text: str, timeout: float = 4) -> bool:
        """Whether one of the fields holds exactly this. With the keyboard up it may have moved."""
        return bool(until(lambda: any(n.kind == 'EditText' and n.text == text for n in self.nodes()), timeout, 0.4))

    def fill(self, label: Wanted | None, text: str) -> None:
        """Puts text into a field in place of what is there, looks whether it arrived, and puts the keyboard away.

        It goes in as one piece, the way a password manager does it: single key strokes from
        outside get lost while the virtual phone is busy. `write` types like a person.
        """
        for _ in range(3):
            field = self._focus(label)
            try:
                self.u2(className='android.widget.EditText', focused=True).set_text(text, timeout=5)
            except Exception as e:
                print(f'    (the field did not take the text yet: {type(e).__name__})', flush=True)
                continue
            if self.holds(text):
                break
        else:
            raise Failed(f'"{text}" did not get into the field at {field.box}. On screen: {self.words()}')
        self.hide_keyboard()

    def write(self, label: Wanted | None, text: str) -> str:
        """Types letter by letter on the keyboard on the screen, the way a person does. What the field holds then."""
        self._focus(label)
        keys = {(n.label or n.text).strip().lower(): n.middle for n in self.nodes() if 'inputmethod' in n.app and n.area > 0}
        for letter in text.lower():
            key = 'space' if letter == ' ' else letter
            if key not in keys:
                raise Failed(f'the keyboard has no key "{key}": {sorted(keys)}')
            self.tap_at(*keys[key])
        self.holds(text)
        arrived = next((n.text for n in self.nodes() if n.kind == 'EditText' and n.focused), '')
        self.hide_keyboard()
        return arrived

    def keyboard(self) -> bool:
        """Whether its keys are on the screen."""
        if 'mInputShown=false' in sh('dumpsys input_method'):
            return False  # quicker than looking
        return any('inputmethod' in n.app and n.area > 0 for n in self.nodes())

    def hide_keyboard(self) -> None:
        for _ in range(3):
            if not self.keyboard():
                return
            print('    (Back, to put the keyboard away)', flush=True)
            self.back()
            until(lambda: not self.keyboard(), 4, 0.3)

    def back(self) -> None:
        sh('input keyevent 4')
        time.sleep(0.7)

    def shot(self, name: str) -> str:
        """Saves the screen as a picture."""
        name = f'{len(self.shots) + 1:03d}-{name}'
        raw = subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True, timeout=60).stdout
        try:
            picture = Image.open(io.BytesIO(raw)).convert('RGB')
        except Exception:
            return f'{name} (no picture)'
        self.picture = picture
        picture.resize((540, round(540 * picture.height / picture.width))).save(self.out / f'{name}.jpg', quality=78)
        small = io.BytesIO()
        picture.resize((270, round(270 * picture.height / picture.width))).save(small, 'JPEG', quality=42)
        self.shots.append((name, base64.b64encode(small.getvalue()).decode()))
        return name

    def film(self, seconds: int, act: Callable[[], None]) -> list[Image.Image]:
        """Films the screen while `act` runs. Fifteen pictures for every second."""
        movie = '/data/local/tmp/film.mp4'
        camera = subprocess.Popen(['adb', 'shell', f'screenrecord --time-limit {seconds} --bit-rate 8000000 {movie}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.2)
        act()
        camera.wait(timeout=seconds + 30)
        adb('pull', movie, str(self.out / 'film.mp4'))
        frames = self.out / 'film'
        frames.mkdir(exist_ok=True)
        for old in frames.glob('*.png'):
            old.unlink()
        subprocess.run(
            [imageio_ffmpeg.get_ffmpeg_exe(), '-loglevel', 'error', '-y', '-i', str(self.out / 'film.mp4'), '-vf', 'fps=15,scale=270:-2', str(frames / '%03d.png')],
            check=True,
            timeout=120,
        )
        return [Image.open(f).convert('RGB') for f in sorted(frames.glob('*.png'))]

    def sheet(self, name: str, pictures: list[Image.Image], across: int = 8) -> None:
        """Pictures side by side as one, kept like a screenshot."""
        small = [x.resize((150, round(150 * x.height / x.width))) for x in pictures]
        w, h = small[0].width + 4, small[0].height + 4
        page = Image.new('RGB', (w * across, h * math.ceil(len(small) / across)), 'white')
        for i, x in enumerate(small):
            page.paste(x, (w * (i % across), h * (i // across)))
        name = f'{len(self.shots) + 1:03d}-{name}'
        page.save(self.out / f'{name}.jpg', quality=78)
        data = io.BytesIO()
        page.save(data, 'JPEG', quality=50)
        self.shots.append((name, base64.b64encode(data.getvalue()).decode()))

    def brightness(self, top: float, bottom: float) -> int:
        """How bright a band of the last picture is, from 0 (black) to 255. 0.97 to 1 is its lower edge."""
        if self.picture is None:
            return -1
        w, h = self.picture.size
        band = self.picture.crop((0, round(h * top), w, round(h * bottom))).convert('L').resize((64, 4))
        points = list(band.getdata())
        return round(sum(points) / len(points))

    def dump(self, name: str) -> None:
        (self.out / f'{name}.xml').write_text(self.u2.dump_hierarchy(pretty=True, max_depth=150))

    # ----- the phone itself ------------------------------------------------------------------

    def now(self) -> float:
        """The phone's own clock, in seconds."""
        return float(sh('date +%s.%N').strip())

    def open(self, url: str) -> None:
        """A link, like the one behind a tapped reminder."""
        sh(f"am start -W -a android.intent.action.VIEW -d '{url}' {APP}")
        time.sleep(1.2)

    def launch(self) -> None:
        sh(f'am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n {APP}/.MainActivity')

    def home(self) -> None:
        sh('input keyevent 3')
        time.sleep(1)

    def front(self) -> str:
        """The screen that has the focus, such as com.deepwork.app/.MainActivity."""
        found = re.search(r'ResumedActivity[:=]\s*ActivityRecord\{\S+ \S+ ([^\s}]+/[^\s}]+)', sh('dumpsys activity activities'))
        return found[1] if found else ''

    def awake(self) -> bool:
        return 'mWakefulness=Awake' in sh('dumpsys power')

    def locked(self) -> bool:
        window = sh('dumpsys window')
        return bool(re.search(r'mDreamingLockscreen=true|isKeyguardShowing=true|mKeyguardShowing=true|showing=true', window))

    def sleep(self) -> None:
        sh('input keyevent 223')
        until(lambda: not self.awake(), 10, 0.3)
        time.sleep(1)

    def wake(self, pin: str | None = None) -> None:
        sh('input keyevent 224')
        time.sleep(0.8)
        sh('wm dismiss-keyguard')
        time.sleep(0.8)
        if pin and self.locked():
            sh(f'input text {pin}')
            sh('input keyevent 66')
            if not until(lambda: not self.locked(), 3, 0.4):
                # from Android 13 its page only takes the numbers on the screen
                for number in pin:
                    self.tap(re.compile(f'^{number}$'), timeout=5)
                sh('input keyevent 66')
                until(lambda: not self.locked(), 4, 0.4)

    def forget_pin(self, pin: str) -> None:
        """No lock on the phone any more, and nothing of it left on the screen."""
        sh(f'locksettings clear --old {pin}')
        self.wake()
        if self.locked():
            # the page that asks for the PIN does not notice that there is none now
            self.sleep()
            self.wake()
        if not until(lambda: not self.locked(), 6):
            raise Failed('the phone stays locked')

    def leave(self) -> None:
        """Back out of the app: its window closes, the app itself stays in memory."""
        for _ in range(8):
            if APP not in self.front():
                return
            self.back()
        raise Failed(f'the app does not close with Back. On screen: {self.words()}')

    def alive(self) -> bool:
        return bool(sh(f'pidof {APP}').strip())

    def close_app(self, must: bool = True) -> bool:
        """The system clears the app out of memory. Its alarms stay, as on a real phone."""
        self.home()
        time.sleep(2)
        for _ in range(6):
            sh(f'am kill {APP}')
            if until(lambda: not self.alive(), 3, 0.3):
                return True
            time.sleep(2)
        if must:
            raise Failed('the app could not be closed')
        return False

    def doze(self) -> str:
        """On battery, screen off, deep in Android's sleep, as after hours on the table. What Android says to it.

        It stays half awake by itself when an alarm clock is due within the hour. That is
        switched off here, so that everything has to come through the deepest sleep.
        """
        sh('settings put global device_idle_constants min_time_to_alarm=1')  # up to Android 11
        sh('device_config put device_idle min_time_to_alarm 1')  # from Android 12
        sh('dumpsys battery unplug')
        self.sleep()
        sh('dumpsys deviceidle enable')
        return sh('dumpsys deviceidle force-idle').strip()

    def undoze(self) -> None:
        sh('dumpsys deviceidle unforce')
        sh('dumpsys battery reset')

    def internet(self, on: bool) -> None:
        state = 'enable' if on else 'disable'
        sh(f'svc wifi {state}')
        sh(f'svc data {state}')
        wanted = until(lambda: self.online() == on, 30, 1)
        if not wanted:
            raise Failed(f"the phone's internet did not go {'on' if on else 'off'}")

    def online(self) -> bool:
        network = re.search(r'Active default network: (\S+)', sh('dumpsys connectivity'))
        return bool(network) and network[1] not in ('none', 'null')

    def restart(self) -> None:
        """Off and on again; ready when the phone says it has started."""
        self._u2 = None
        for p in [self._log, *self._full]:
            if p and p.poll() is None:
                p.terminate()
        adb('reboot')
        time.sleep(8)
        adb('wait-for-device', timeout=240)
        self.start_logs(from_the_start=True)
        if not until(lambda: sh('getprop sys.boot_completed').strip() == '1', 240, 1.5):
            raise Failed('the phone did not start again')
        if self._log.poll() is not None:  # the connection was cut once more on the way up
            self.start_logs(from_the_start=True)

    def notes(self) -> list[str]:
        """The titles of the app's notifications."""
        found, mine = [], False
        for line in sh('dumpsys notification --noredact').splitlines():
            if 'NotificationRecord(' in line:
                mine = f'pkg={APP}' in line
            elif mine and 'android.title=' in line:
                title = line.split('android.title=', 1)[1].strip()
                found.append(re.sub(r'^\w+ \((.*)\)$', r'\1', title))
        return found

    def alarms(self) -> list[str]:
        """What the phone's alarm clock holds for the app."""
        return [x.strip() for x in sh('dumpsys alarm').splitlines() if APP in x and re.search(r'RTC|Alarm\{', x)]

    # ----- what the app keeps ---------------------------------------------------------------

    def saved(self, name: str):
        """A file the app keeps for the time without internet: state, outbox."""
        for _ in range(8):
            text = sh(f'su 0 cat /data/data/{APP}/files/{name}.json')
            try:
                return json.loads(text) if text[:1] in ('[', '{') else None
            except ValueError:
                time.sleep(0.3)  # it is being written right now
        raise Failed(f'{name}.json cannot be read: {text[:120]}')

    def memory(self, key: str):
        """What the ringing engine has saved: plan, extras, armed, fired, log, queue, settings."""
        file = f'/data/data/{APP}/shared_prefs/deepwork.phone.xml'

        def read() -> str | None:
            # while Android rewrites it, the file is missing, empty or cut off for a moment
            xml = sh(f'su 0 cat {file}')
            return xml if re.search(r'</map>\s*$|<map />', xml) else None

        xml = until(read, 8, 0.3)
        if not xml:
            raise Failed(f"the ringing engine has saved nothing ({sh(f'su 0 ls -l {file} 2>&1').strip()[:200]})")
        for e in ET.fromstring(xml[xml.index('<map') :]):
            if e.get('name') == key:
                return json.loads(e.text or 'null')
        return None

    def plan(self) -> list[dict]:
        """Every reminder and call the phone is going to make, in time order."""
        both = [*(self.memory('plan') or []), *(self.memory('extras') or [])]
        return sorted({a['id']: a for a in both}.values(), key=lambda a: a['at'])


def until(check: Callable, timeout: float, step: float = 0.5):
    """Repeats `check` until it gives something; None when the time is up."""
    end = time.monotonic() + timeout
    while True:
        found = check()
        if found:
            return found
        if time.monotonic() >= end:
            return None
        time.sleep(step)
