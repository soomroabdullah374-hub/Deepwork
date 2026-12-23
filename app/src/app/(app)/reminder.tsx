// Add or change one of your own reminders.

import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';
import { DateTile, TimeTile } from '@/features/pickers';
import { api, type ReminderInput } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { clock } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { daysPhrase } from '@/lib/model';
import { goBack } from '@/lib/nav';
import { useChange, useLoadedState, useNow } from '@/lib/queries';
import { addDays, dayLabel, hhmm, localDate, localMinutes, minutesToTime, timeToMinutes } from '@/lib/time';
import { Button, Card, DayPills, Field, Icon, Screen, Segmented, T, TopBar } from '@/ui';

export default function ReminderForm() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const state = useLoadedState();
  const existing = id ? state.reminders.find((r) => r.id === id) : undefined;
  const now = useNow(30_000);
  const tz = state.profile.timezone;
  const today = localDate(now, tz);

  const [about, setAbout] = useState(existing?.about ?? 'note');
  const [title, setTitle] = useState(existing?.about === 'note' ? existing.title : '');
  const [mode, setMode] = useState(existing?.mode ?? 'call');
  const [time, setTime] = useState(() => (existing ? hhmm(existing.at_time) : minutesToTime((Math.ceil((localMinutes(now, tz) + 10) / 30) * 30) % 1440)));
  const [repeat, setRepeat] = useState<'once' | 'weekly'>(existing && !existing.on_date ? 'weekly' : 'once');
  const [day, setDay] = useState<string | null>(existing?.on_date ?? null);
  const [days, setDays] = useState<number[]>(existing?.weekdays.length ? existing.weekdays : [0, 1, 2, 3, 4, 5, 6]);
  const save = useChange((input: ReminderInput) => api.saveReminder(input, existing?.id));
  const remove = useChange(api.deleteReminder);

  const later = timeToMinutes(time) > localMinutes(now, tz);
  // the next time the clock shows it, until a day is picked
  const date = day ?? (later ? today : addDays(today, 1));
  const over = repeat === 'once' && (date < today || (date === today && !later));
  const ready = (about === 'schedule' || title.trim()) && !over && (repeat === 'once' || days.length > 0);
  const when = `${repeat === 'once' ? dayLabel(date) : daysPhrase(days)}, ${clock(time)}`;
  const does = mode === 'call' ? 'DeepWork calls you' : 'DeepWork sends you a note';

  const submit = () =>
    save.mutate(
      {
        about,
        title: about === 'schedule' ? 'My schedule' : title.trim(),
        mode,
        at_time: time,
        on_date: repeat === 'once' ? date : null,
        weekdays: repeat === 'weekly' ? days : [],
        enabled: true,
      },
      {
        onSuccess: () => {
          showBanner(`${does}: ${when}.`);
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
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'call', label: 'Call me' },
            { value: 'notify', label: 'Send a note' },
          ]}
        />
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
            <Field label="What" value={title} onChangeText={(t) => setTitle(t.slice(0, 120))} placeholder="Call the doctor, take the medicine…" autoFocus={!existing} />
          ) : (
            <T variant="bodySm" tone="secondary">
              {mode === 'call' ? 'It tells you everything on your plan, and you can change it by talking.' : 'A note with everything on your plan.'}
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
          {repeat === 'once' ? <DateTile label="Day" value={date} minimum={today} maximum={addDays(today, 366)} onChange={setDay} /> : null}
          <TimeTile label="Time" title="At what time?" value={time} onChange={setTime} />
        </View>
        {repeat === 'weekly' ? <DayPills value={days} onChange={setDays} /> : null}
        {over ? <T tone="danger">That time has passed already. Pick a later one.</T> : null}
        {ready ? (
          <Card tone="sunk" style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <Icon name={mode === 'call' ? 'phone' : 'bell'} size={20} />
            <T variant="bodySm" style={{ flex: 1 }}>{`${does}: ${when}. ${about === 'note' ? `“${title.trim()}”` : 'With your schedule.'}`}</T>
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
