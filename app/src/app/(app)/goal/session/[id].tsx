// One more session of a goal, besides its rhythm.

import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { DURATIONS } from '@/features/goal-form';
import { DurationTile } from '@/features/pickers';
import { useWhen, WhenPicker } from '@/features/when';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { useGoBack } from '@/lib/nav';
import { useChange, useLoadedState } from '@/lib/queries';
import { whyNot } from '@/lib/session';
import { addDays, hhmm, localDate, shortDate } from '@/lib/time';
import type { Goal } from '@/lib/types';
import { Button, Screen, T, TopBar } from '@/ui';

export default function AddSession() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const goal = useLoadedState().goals.find((g) => g.id === id);
  if (goal) return <Form goal={goal} />;
  return (
    <Screen>
      <TopBar close />
      <T variant="h2">This goal is gone.</T>
    </Screen>
  );
}

function Form({ goal }: { goal: Goal }) {
  const goBack = useGoBack();
  const { profile } = useLoadedState();
  const today = localDate(new Date(), profile.timezone);
  const [minutes, setMinutes] = useState(goal.rule?.duration_min ?? 60);
  const found = useQuery({ queryKey: ['free-slots', goal.id, minutes], queryFn: () => api.freeSlotsForGoal(goal.id, minutes) });
  const when = useWhen(found, { date: today, time: hhmm(goal.rule?.start_time ?? '20:00') });
  const [why, setWhy] = useState<string | null>(null);
  const add = useChange((starts_at: string) => api.addSession(goal.id, { starts_at, minutes }));
  const ahead = goal.deadline >= today;

  const submit = () => {
    if (!when.target) return;
    if (new Date(when.target).getTime() + minutes * 60_000 <= Date.now()) return setWhy('Pick a time that has not passed yet.');
    add.mutate(when.target, {
      onSuccess: () => {
        showBanner(`Session added: ${when.label}.`);
        goBack();
      },
      onError: (err) => setWhy(whyNot(err, profile)),
    });
  };

  return (
    <Screen
      footer={
        <>
          {why ? <T tone="danger">{why}</T> : null}
          <Button label={when.target ? `Add ${when.label}` : 'Pick a time'} disabled={!when.target} loading={add.isPending} onPress={submit} />
        </>
      }
    >
      <TopBar close />
      <View style={{ gap: 6 }}>
        <T variant="h1">Add a session</T>
        <T tone="secondary">{`For ${goal.title}, besides its usual days.${ahead ? ` The deadline is ${shortDate(goal.deadline)}.` : ''}`}</T>
      </View>
      <View style={{ flexDirection: 'row' }}>
        <DurationTile
          label="Lasts"
          title="How long?"
          value={minutes}
          presets={DURATIONS}
          min={5}
          max={480}
          onChange={(m) => {
            setMinutes(m);
            setWhy(null);
          }}
        />
      </View>
      <WhenPicker when={when} found={found} minutes={minutes} earliest={today} latest={ahead ? goal.deadline : addDays(today, 60)} none="in the next days. Pick a time by hand, or make it shorter." onChange={() => setWhy(null)} />
    </Screen>
  );
}
