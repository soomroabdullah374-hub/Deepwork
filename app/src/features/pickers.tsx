// Time, length and date pickers. Times and lengths can be typed ("8:30 pm", "raat 8 baje",
// "1h 30m", "dedh ghanta"), stepped, or picked on the system clock (Android) or a wheel (iOS).

import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Keyboard, Platform, Pressable, View } from 'react-native';
import { clock, clock24 } from '@/lib/clock';
import { parseClock } from '@/lib/clockTime';
import { parseDuration } from '@/lib/duration';
import { fonts, radius, useTheme } from '@/lib/theme';
import { dayLabel, hhmm, lengthLabel, minutesToTime, timeToMinutes } from '@/lib/time';
import { Button, Chip, Field, IconButton, Sheet, T } from '@/ui';

function toDate(time: string): Date {
  const [h, m] = hhmm(time).split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d;
}

const dayMinutes = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** Pick a time: type it ("8:30 pm", "raat 8 baje"), step it, or use the clock. */
export function TimeSheet({
  visible,
  onClose,
  title,
  hint,
  value,
  onChange,
  onOff,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  hint?: string;
  value: string;
  onChange: (t: string) => void;
  /** With this it can also be switched off. */
  onOff?: () => void;
}) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      {visible ? <TimeChoice title={title} hint={hint} value={value} onChange={onChange} onOff={onOff} onClose={onClose} /> : null}
    </Sheet>
  );
}

function TimeChoice({ title, hint, value, onChange, onOff, onClose }: Omit<Parameters<typeof TimeSheet>[0], 'visible'>) {
  const [draft, setDraft] = useState(timeToMinutes(value));
  const [typed, setTyped] = useState('');
  const h24 = clock24();
  const set = (m: number) => {
    setTyped('');
    setDraft(((m % 1440) + 1440) % 1440);
  };
  const parsed = typed.trim() ? parseClock(typed) : null;
  const typedHint = !typed.trim() ? undefined : parsed ? `= ${clock(parsed)}` : 'Try 8:30 pm, 20:30 or raat 8 baje.';
  const onType = (text: string) => {
    setTyped(text);
    const t = parseClock(text);
    if (t) setDraft(timeToMinutes(t));
  };
  const pick = () =>
    DateTimePickerAndroid.open({
      value: toDate(minutesToTime(draft)),
      mode: 'time',
      is24Hour: h24,
      onChange: (e, d) => {
        if (e.type === 'set' && d) set(dayMinutes(d));
      },
    });
  const shown = clock(minutesToTime(draft));
  return (
    <>
      <T variant="h2">{title}</T>
      {hint ? <T tone="secondary">{hint}</T> : null}
      <Field
        label="Type it"
        value={typed}
        onChangeText={onType}
        placeholder="8:30 pm, 20:30, raat 8 baje…"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        hint={typedHint}
      />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Stepper label="Hour" value={h24 ? shown.slice(0, 2) : shown.replace(/:\d\d/, '')} onMinus={() => set(draft - 60)} onPlus={() => set(draft + 60)} />
        <Stepper label="Minute" value={minutesToTime(draft).slice(3)} onMinus={() => set(draft - 5)} onPlus={() => set(draft + 5)} />
      </View>
      {Platform.OS === 'android' ? (
        <Button label="Pick on the clock" icon="clock" variant="link" onPress={pick} style={{ alignSelf: 'center' }} />
      ) : (
        <DateTimePicker value={toDate(minutesToTime(draft))} mode="time" display="spinner" is24Hour={h24} onChange={(_, d) => d && set(dayMinutes(d))} />
      )}
      <Button
        label={`Use ${shown}`}
        onPress={() => {
          onChange(minutesToTime(draft));
          onClose();
        }}
      />
      {onOff ? (
        <Button
          label="Turn off"
          variant="secondary"
          onPress={() => {
            onOff();
            onClose();
          }}
        />
      ) : null}
    </>
  );
}

/** A tile like "Starts 8:00 PM" that opens the time sheet. */
export function TimeTile({
  label,
  value,
  onChange,
  title,
  note,
}: {
  label: string;
  value: string;
  onChange: (t: string) => void;
  title?: string;
  /** Shown after the time, e.g. "next day". */
  note?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tile label={label} value={clock(value)} note={note} onPress={() => setOpen(true)} />
      <TimeSheet visible={open} onClose={() => setOpen(false)} title={title ?? label} value={value} onChange={onChange} />
    </>
  );
}

const BEFORE = [5, 10, 15, 20, 30, 45, 60, 90, 120];
const BEFORE_MAX = 240;

export interface MinutesChoice {
  title: string;
  hint?: string;
  /** Minutes before; 0: `zero`; null: what applies anyway. */
  value: number | null;
  /** What 0 means: off, unless it is a time of its own ("At its time"). */
  zero?: string;
  /** Where 0 is a time: the choice of nothing at all. */
  off?: { on: boolean; choose: () => void };
  /** What applies while nothing is set here (null: nothing at all). Leave out where there is nothing above it. */
  usual?: number | null;
  /** Where that comes from: "Usual", "As the goal". */
  usualName?: string;
  onChange: (minutes: number | null) => void;
}

const OFF = 'Off';
const before = (minutes: number | null, zero: string) => (minutes === null ? OFF : minutes ? lengthLabel(minutes) : zero);

/** How long before: common choices, off, or any time typed ("25 min", "aadha ghanta"). */
export function MinutesSheet({ visible, onClose, ...choice }: MinutesChoice & { visible: boolean; onClose: () => void }) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      {visible ? <MinutesPick {...choice} onClose={onClose} /> : null}
    </Sheet>
  );
}

function MinutesPick({ title, hint, value, zero = OFF, off, usual, usualName = 'Usual', onChange, onClose }: MinutesChoice & { onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const parsed = typed.trim() ? parseDuration(typed) : null;
  const fits = parsed !== null && parsed >= 1 && parsed <= BEFORE_MAX;
  const use = (minutes: number | null) => {
    onChange(minutes);
    onClose();
  };
  const chip = (label: string, minutes: number | null) => (
    <Chip key={label} label={label} selected={!off?.on && value === minutes} tone="kiln" onPress={() => use(minutes)} />
  );
  const none = () => {
    off?.choose();
    onClose();
  };
  return (
    <>
      <T variant="h2">{title}</T>
      {hint ? <T tone="secondary">{hint}</T> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {usual !== undefined ? chip(`${usualName}: ${before(usual, zero).replace(/^[A-Z]/, (x) => x.toLowerCase())}`, null) : null}
        {off ? chip(zero, 0) : null}
        {BEFORE.map((m) => chip(lengthLabel(m), m))}
        {off ? <Chip label={OFF} selected={off.on} tone="kiln" onPress={none} /> : chip(zero, 0)}
      </View>
      <Field
        label="Or type it"
        value={typed}
        onChangeText={setTyped}
        placeholder="25 min, 1h 15m, aadha ghanta…"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={() => fits && use(parsed)}
        hint={!typed.trim() ? undefined : fits ? `= ${lengthLabel(parsed)} before` : 'From 1 minute to 4 hours: 25 min, 1h 15m, aadha ghanta.'}
      />
      {fits ? <Button label={`Use ${lengthLabel(parsed)}`} onPress={() => use(parsed)} /> : null}
    </>
  );
}

/** A tile like "Notification 30 min before". */
export function MinutesTile({ label, ...choice }: MinutesChoice & { label: string }) {
  const [open, setOpen] = useState(false);
  const { value, zero = OFF, off, usual, usualName = 'Usual' } = choice;
  const shown = off?.on ? null : (value ?? usual ?? null);
  const note = off?.on ? undefined : shown ? 'before' : value === null ? usualName.toLowerCase() : undefined;
  return (
    <>
      <Tile label={label} value={before(shown, zero)} note={note} onPress={() => setOpen(true)} />
      <MinutesSheet visible={open} onClose={() => setOpen(false)} {...choice} />
    </>
  );
}

/** Both tiles side by side: the notification and the call before something on the calendar. */
export function AlertTiles({
  lead,
  call,
  usual,
  usualName,
  callMode,
  onChange,
}: {
  lead: number | null;
  call: number | null;
  usual: { lead: number; call: number };
  usualName?: string;
  callMode: 'missed' | 'always';
  onChange: (times: { lead_min?: number | null; call_lead_min?: number | null }) => void;
}) {
  return (
    <View style={{ flexDirection: 'row', gap: 10 }}>
      <MinutesTile
        label="Notification"
        title="How long before should your phone notify you?"
        value={lead}
        usual={usual.lead}
        usualName={usualName}
        onChange={(lead_min) => onChange({ lead_min })}
      />
      <MinutesTile
        label="Call"
        title="How long before should it call you?"
        hint={callMode === 'missed' ? 'It only rings if you missed the notification.' : undefined}
        value={call}
        usual={usual.call}
        usualName={usualName}
        onChange={(call_lead_min) => onChange({ call_lead_min })}
      />
    </View>
  );
}

/** "45m", "2h", "1h 30m". */
export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function Stepper({ label, value, onMinus, onPlus }: { label: string; value: number | string; onMinus: () => void; onPlus: () => void }) {
  const { c } = useTheme();
  return (
    <View
      style={{
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderRadius: radius.input,
        borderWidth: 1,
        borderColor: c.line,
        backgroundColor: c.surface,
        padding: 6,
      }}
    >
      <IconButton icon="minus" label={`Less (${label.toLowerCase()})`} size={40} iconSize={18} onPress={onMinus} />
      <View style={{ alignItems: 'center' }}>
        <T style={{ fontFamily: fonts.monoMedium, fontSize: 22, lineHeight: 28, color: c.text }}>{String(value)}</T>
        <T variant="caption" tone="secondary">
          {label}
        </T>
      </View>
      <IconButton icon="plus" label={`More (${label.toLowerCase()})`} size={40} iconSize={18} onPress={onPlus} />
    </View>
  );
}

interface LengthChoice {
  title: string;
  hint?: string;
  value: number;
  onChange: (minutes: number) => void;
  presets: number[];
  min: number;
  max: number;
}

/** Pick a length: common ones, any length typed ("1h 40m", "dedh ghanta"), or steppers. */
export function DurationSheet({ visible, onClose, ...choice }: LengthChoice & { visible: boolean; onClose: () => void }) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      {visible ? <LengthPick {...choice} onClose={onClose} /> : null}
    </Sheet>
  );
}

function LengthPick({ title, hint, value, onChange, presets, min, max, onClose }: LengthChoice & { onClose: () => void }) {
  const [draft, setDraft] = useState(value);
  const [typed, setTyped] = useState('');
  const set = (m: number) => {
    setTyped('');
    setDraft(Math.min(max, Math.max(min, m)));
  };
  const parsed = typed.trim() ? parseDuration(typed) : null;
  const typedHint = !typed.trim()
    ? undefined
    : parsed === null
      ? 'Try 45m, 1h 30m, 2.5h or dedh ghanta.'
      : parsed < min || parsed > max
        ? `That's ${durationLabel(parsed)}. Pick ${durationLabel(min)} to ${durationLabel(max)}.`
        : `= ${durationLabel(parsed)}`;
  const onType = (text: string) => {
    setTyped(text);
    const m = parseDuration(text);
    if (m !== null && m >= min && m <= max) setDraft(m);
  };
  return (
    <>
      <T variant="h2">{title}</T>
      {hint ? <T tone="secondary">{hint}</T> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {presets.map((o) => (
          <Chip key={o} label={durationLabel(o)} mono selected={o === draft} tone="kiln" onPress={() => set(o)} />
        ))}
      </View>
      <Field
        label="Or type it"
        value={typed}
        onChangeText={onType}
        placeholder="1h 40m, 95 min, dedh ghanta…"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        hint={typedHint}
      />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Stepper label="Hours" value={Math.floor(draft / 60)} onMinus={() => set(draft - 60)} onPlus={() => set(draft + 60)} />
        <Stepper label="Minutes" value={draft % 60} onMinus={() => set(draft - 5)} onPlus={() => set(draft + 5)} />
      </View>
      <T variant="caption" tone="secondary">{`Anything from ${durationLabel(min)} to ${durationLabel(max)}.`}</T>
      <Button
        label={`Use ${durationLabel(draft)}`}
        onPress={() => {
          onChange(draft);
          onClose();
        }}
      />
    </>
  );
}

/** A tile like "Lasts 1h 30m" that opens the length sheet. */
export function DurationTile({ label, ...choice }: LengthChoice & { label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tile label={label} value={durationLabel(choice.value)} onPress={() => setOpen(true)} />
      <DurationSheet visible={open} onClose={() => setOpen(false)} {...choice} />
    </>
  );
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const toDay = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};
const fromDay = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** A tile like "Date Tue 3 Nov" that opens a date picker. Dates are "YYYY-MM-DD". */
export function DateTile({
  label,
  value,
  onChange,
  minimum,
  maximum,
}: {
  label: string;
  value: string;
  onChange: (date: string) => void;
  minimum?: string;
  maximum?: string;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(toDay(value));
  const limits = { minimumDate: minimum ? toDay(minimum) : undefined, maximumDate: maximum ? toDay(maximum) : undefined };
  const press = () => {
    if (Platform.OS === 'android') {
      Keyboard.dismiss(); // like every sheet: or it is back when the dialog goes
      DateTimePickerAndroid.open({
        value: toDay(value),
        mode: 'date',
        ...limits,
        onChange: (e, d) => {
          if (e.type === 'set' && d) onChange(fromDay(d));
        },
      });
    } else {
      setDraft(toDay(value));
      setOpen(true);
    }
  };
  return (
    <>
      <Tile label={label} value={dayLabel(value)} onPress={press} />
      {Platform.OS !== 'android' ? (
        <Sheet visible={open} onClose={() => setOpen(false)}>
          <T variant="h2">{label}</T>
          <DateTimePicker value={draft} mode="date" display="inline" {...limits} onChange={(_, d) => d && setDraft(d)} />
          <Button
            label="Done"
            onPress={() => {
              onChange(fromDay(draft));
              setOpen(false);
            }}
          />
        </Sheet>
      ) : null}
    </>
  );
}

export function Tile({
  label,
  value,
  note,
  active,
  onPress,
}: {
  label: string;
  value: string;
  note?: string;
  /** Highlighted, e.g. the end of a date range the next tap sets. */
  active?: boolean;
  onPress?: () => void;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label} ${value}${note ? `, ${note}` : ''}`}
      accessibilityState={active === undefined ? undefined : { selected: active }}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 64,
        borderRadius: radius.input,
        borderWidth: active ? 2 : 1,
        borderColor: active ? c.mark : c.line,
        backgroundColor: c.surface,
        paddingHorizontal: active ? 11 : 12,
        paddingVertical: 10,
        justifyContent: 'center',
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <T variant="caption" tone="secondary">
        {label}
      </T>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 6 }}>
        <T style={{ fontFamily: fonts.monoMedium, fontSize: 20, lineHeight: 26, color: c.text }}>{value}</T>
        {note ? (
          <T variant="caption" tone="secondary">
            {note}
          </T>
        ) : null}
      </View>
    </Pressable>
  );
}
