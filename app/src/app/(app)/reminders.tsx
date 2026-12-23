// Your own reminders: "remind me at 5 about the doctor", "every morning tell me my day". They
// take no time on the calendar, and need no goal.

import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { TimeSheet } from '@/features/pickers';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { clock } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { daysPhrase } from '@/lib/model';
import { useChange, useLoadedState, useNow } from '@/lib/queries';
import { reminderAlerts } from '@/lib/rings';
import { dayLabel, hhmm, localToUtc } from '@/lib/time';
import type { Profile, Reminder } from '@/lib/types';
import { Button, Row, Rows, Screen, Switch, T, TopBar } from '@/ui';

const when = (r: Reminder) => `${r.on_date ? dayLabel(r.on_date) : daysPhrase(r.weekdays)}, ${clock(r.at_time)}`;

export default function Reminders() {
  const state = useLoadedState();
  const { profile } = state;
  const now = useNow(60_000);
  const [picking, setPicking] = useState(false);
  const change = useChange((r: Reminder) => api.saveReminder({ ...r, enabled: !r.enabled }, r.id));
  const daily = useChange((daily_call_at: Profile['daily_call_at']) => api.updateProfile({ daily_call_at }));
  const failed = { onError: (e: unknown) => showBanner(errorMessage(e), 'danger') };
  // one that is over stays in the list until its day has passed
  const over = (r: Reminder) => r.on_date !== null && localToUtc(`${r.on_date}T${hhmm(r.at_time)}`, profile.timezone) <= now;
  const list = [...state.reminders].sort((a, b) => Number(over(a)) - Number(over(b)) || (a.on_date ?? '').localeCompare(b.on_date ?? '') || a.at_time.localeCompare(b.at_time));

  return (
    <Screen footer={<Button label="Add a reminder" icon="plus" onPress={() => router.push('/reminder')} />}>
      <TopBar />
      <View style={{ gap: 4 }}>
        <T variant="h1">My reminders</T>
        <T tone="secondary">For what needs no time on your calendar: a phone call, medicine, a bill. Your phone notifies you and calls you before each one.</T>
      </View>
      {!profile.notifications_enabled ? <T tone="danger">Notifications and calls are off in Settings, so none of these come.</T> : null}

      <Rows>
        <Row
          icon="phone"
          label="Daily call with my schedule"
          caption={profile.daily_call_at ? `Every day with something planned, ${clock(profile.daily_call_at)}` : 'Off'}
          onPress={() => setPicking(true)}
          right={
            <Switch
              label="Daily call with my schedule"
              value={profile.daily_call_at !== null}
              onChange={(on) => (on ? setPicking(true) : daily.mutate(null, failed))}
            />
          }
        />
        {list.map((r) => (
          <Row
            key={r.id}
            icon={r.mode === 'call' ? 'phone' : 'bell'}
            label={r.title}
            caption={over(r) ? `Was ${when(r)}` : `${when(r)}\n${reminderAlerts(r, profile)}`}
            onPress={() => router.push({ pathname: '/reminder', params: { id: r.id } })}
            right={over(r) ? undefined : <Switch label={r.title} value={r.enabled} onChange={() => change.mutate(r, failed)} />}
          />
        ))}
      </Rows>
      {list.length === 0 ? <T tone="secondary">You can also just say it to the assistant: “Kal shaam 5 baje yaad dilana, doctor ko phone karna hai.”</T> : null}

      <TimeSheet
        visible={picking}
        onClose={() => setPicking(false)}
        title="When should I call you?"
        hint="Early in the day it tells today, late in the evening tomorrow."
        value={hhmm(profile.daily_call_at ?? '08:00')}
        onChange={(time) => daily.mutate(time, failed)}
        onOff={profile.daily_call_at ? () => daily.mutate(null, failed) : undefined}
      />
    </Screen>
  );
}
