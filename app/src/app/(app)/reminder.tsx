// Add or change one of your own reminders: a notification, a call, and "It's time", each at a
// time you can see and change here. No goal and no room on the calendar needed.

import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';
import { DateTile, MinutesTile, TimeTile } from '@/features/pickers';
import { reminderTimes } from '@/lib/agenda';
import { api, type ReminderInput } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { clock } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { daysPhrase } from '@/lib/model';
import { anewForLink, useGoBack } from '@/lib/nav';
import { useChange, useLoadedState, useNow } from '@/lib/queries';
import { reminderLine } from '@/lib/rings';
import { addDays, dayLabel, hhmm, localDate, localMinutes, localToUtc, minutesToTime, timeToMinutes } from '@/lib/time';
import { Button, Card, DayPills, Field, Icon, Screen, Segmented, T, TopBar } from '@/ui';

const MIN = 60_000;

export default anewForLink(ReminderForm);

function ReminderForm() {
  const goBack = useGoBack();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const state = useLoadedState();
  const { profile } = state;
  const existing = id ? state.reminders.find((r) => r.id === id) : undefined;
  const now = useNow(30_000);
  const tz = profile.timezone;
  const today = localDate(now, tz);

  const [about, setAbout] = useState(existing?.about ?? 'note');
  const [title, setTitle] = useState(existing?.about === 'note' ? existing.title : '');
  const [mode, setMode] = useState(existing?.mode ?? 'call');
  const [alerts, setAlerts] = useState({ lead_min: existing?.lead_min ?? null, call_lead_min: existing?.call_lead_min ?? null });
  // the next half hour that leaves room for the notification and the call before it
  const [time, setTime] = useState(() => (existing ? hhmm(existing.at_time) : minutesToTime((Math.ceil((localMinutes(now, tz) + 35) / 30) * 30) % 1440)));
  const [repeat, setRepeat] = useState<'once' | 'weekly'>(existing && !existing.on_date ? 'weekly' : 'once');
  const [day, setDay] = useState<string | null>(existing?.on_date ?? null);
  const [days, setDays] = useState<number[]>(existing?.weekdays.length ? existing.weekdays : [0, 1, 2, 3, 4, 5, 6]);
  const save = useChange((input: ReminderInput) => api.saveReminder(input, existing?.id));
  const remove = useChange(api.deleteReminder);

  const later = timeToMinutes(time) > localMinutes(now, tz);
  // the next time the clock shows it, until a day is picked
  const date = day ?? (later ? today : addDays(today, 1));
  const once = repeat === 'once';
  const over = once && (date < today || (date === today && !later));
  const ready = (about === 'schedule' || title.trim()) && !over && (once || days.length > 0);
  const when = `${once ? dayLabel(date) : daysPhrase(days)}, ${clock(time)}`;
  const soon = once ? (localToUtc(`${date}T${time}`, tz).getTime() - now.getTime()) / MIN : undefined;
  const line = reminderLine(time, reminderTimes({ about, mode, ...alerts }, profile), profile, soon);
  const usual = reminderTimes({ about, mode: 'call', lead_min: null, call_lead_min: null }, profile);

  const submit = () =>
    save.mutate(
      {
        about,
        title: about === 'schedule' ? 'My schedule' : title.trim(),
        mode,
        at_time: time,
        on_date: once ? date : null,
        weekdays: once ? [] : days,
        ...(about === 'schedule' ? { lead_min: null, call_lead_min: null } : alerts),
        enabled: true,
      },
      {
        onSuccess: () => {
          showBanner(`${existing ? 'Saved' : 'Reminder set'}. ${line}`, undefined, 6000);
          goBack();
        },
        onError: (e) => showBanner(errorMessage(e), 'danger', 5000),
      },
    );

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <Screen footer={<Button label={existing ? 'Save' : 'Set reminder'} disabled={!ready} loading={save.isPending} onPress={submit} />}>
        <TopBar close />
        <T variant="h1">{existing ? 'Change reminder' : 'New reminder'}</T>
        <View style={{ gap: 10 }}>
          <T variant="label">About</T>
          <Segmented
            value={about}
            onChange={setAbout}
            options={[
              { value: 'note', label: 'Something to do' },
              { value: 'schedule', label: 'My schedule' },
            ]}
          />
          {about === 'note' ? (
            <Field label="What" value={title} onChangeText={(t) => setTitle(t.slice(0, 80))} placeholder="Call the doctor, take the medicine…" autoFocus={!existing} />
          ) : (
            <T variant="bodySm" tone="secondary">
              {mode === 'call' ? 'It tells you everything on your plan, and you can change it by talking.' : 'A notification with everything on your plan.'}
            </T>
          )}
        </View>
        <Segmented
          value={repeat}
          onChange={setRepeat}
          options={[
            { value: 'once', label: 'Once' },
            { value: 'weekly', label: 'Every week' },
          ]}
        />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {once ? <DateTile label="Day" value={date} minimum={today} maximum={addDays(today, 366)} onChange={setDay} /> : null}
          <TimeTile label="Time" title="At what time?" value={time} onChange={setTime} />
        </View>
        {once ? null : <DayPills value={days} onChange={setDays} />}
        {about === 'schedule' ? (
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: 'call', label: 'Call me' },
              { value: 'notify', label: 'Notification only' },
            ]}
          />
        ) : (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <MinutesTile
              label="Notification"
              title="How long before should your phone notify you?"
              value={alerts.lead_min}
              usual={usual.lead}
              onChange={(lead_min) => setAlerts({ ...alerts, lead_min })}
            />
            <MinutesTile
              label="Call"
              title="When should it call you?"
              hint={profile.call_mode === 'missed' ? 'It only rings if you missed the notification.' : undefined}
              value={alerts.call_lead_min}
              zero="At its time"
              off={{ on: mode === 'notify', choose: () => setMode('notify') }}
              usual={usual.call}
              onChange={(call_lead_min) => {
                setMode('call');
                setAlerts({ ...alerts, call_lead_min });
              }}
            />
          </View>
        )}
        {over ? <T tone="danger">That time has passed already. Pick a later one.</T> : null}
        {ready ? (
          <Card tone="sunk" style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <Icon name={mode === 'call' ? 'phone' : 'bell'} size={20} />
            <View style={{ flex: 1, gap: 2 }}>
              <T variant="label">{when}</T>
              <T variant="bodySm" tone="secondary">
                {line}
              </T>
            </View>
          </Card>
        ) : null}
        {existing ? (
          <Button
            label="Delete reminder"
            variant="link"
            style={{ alignSelf: 'center' }}
            loading={remove.isPending}
            onPress={() =>
              remove.mutate(existing.id, {
                onSuccess: () => {
                  showBanner('Reminder deleted.');
                  goBack();
                },
                onError: (e) => showBanner(errorMessage(e), 'danger'),
              })
            }
          />
        ) : null}
      </Screen>
    </KeyboardAvoidingView>
  );
}
