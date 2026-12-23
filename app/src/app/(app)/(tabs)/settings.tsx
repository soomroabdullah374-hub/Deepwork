// [15] Settings: how and when DeepWork reminds and calls, the day, looks, your data.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { installedVersion } from '../../../../modules/deepwork-call';
import { usePhoneSetup } from '@/features/phone';
import { DurationSheet, durationLabel, MinutesSheet, TimeSheet, TimeTile } from '@/features/pickers';
import { api } from '@/lib/api';
import { forgetAccount } from '@/lib/auth';
import { showBanner } from '@/lib/banner';
import { clock } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { overlapCount } from '@/lib/model';
import { type PhonePrefs, setPhonePrefs, setTheme, usePhonePrefs } from '@/lib/prefs';
import { STATE_KEY, useLoadedState } from '@/lib/queries';
import { replan } from '@/lib/sync';
import { screenPadding, type ThemePreference, useTheme } from '@/lib/theme';
import { deviceTimeZone, hhmm, lengthLabel, zoneLabel } from '@/lib/time';
import type { AppState, Profile } from '@/lib/types';
import { lookForUpdate, useUpdate } from '@/lib/update';
import { Avatar, Button, Card, Field, Group, IconButton, Row, Segmented, Sheet, Switch, T, TAB_BAR_SPACE, TopShade } from '@/ui';

type Page = 'profile' | 'lead' | 'call' | 'daily' | 'briefing' | 'evening' | 'target' | 'quiet' | 'delete';

const before = (minutes: number) => (minutes ? `${lengthLabel(minutes)} before` : 'Off');
const at = (time: string | null) => (time ? clock(time) : 'Off');

export default function Settings() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const state = useLoadedState();
  const qc = useQueryClient();
  const p = state.profile;
  const phone = usePhonePrefs();
  const { checks, missing } = usePhoneSetup();
  const [page, setPage] = useState<Page | null>(null);
  const [name, setName] = useState(p.display_name);
  const [quiet, setQuiet] = useState({ start: hhmm(p.quiet_start), end: hhmm(p.quiet_end) });
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, staleTime: 10 * 60_000 });
  const clashes = overlapCount(state.blocks) + state.conflicts.length;
  const deviceTz = deviceTimeZone();
  const on = p.notifications_enabled;
  const mine = state.reminders.filter((r) => r.enabled).length;
  const { next: newer } = useUpdate();
  const close = () => setPage(null);

  const save = async (patch: Partial<Profile>, message?: string) => {
    const previous = qc.getQueryData<AppState>(STATE_KEY);
    if (previous) qc.setQueryData<AppState>(STATE_KEY, { ...previous, profile: { ...previous.profile, ...patch } });
    try {
      await api.updateProfile(patch);
      await qc.invalidateQueries({ queryKey: STATE_KEY });
      if (message) showBanner(message);
    } catch (err) {
      if (previous) qc.setQueryData(STATE_KEY, previous);
      showBanner(errorMessage(err), 'danger');
    }
  };
  const savePhone = (patch: Partial<PhonePrefs>) => {
    setPhonePrefs(patch);
    void replan();
  };

  const lookNow = async () => {
    setBusy('update');
    const found = await lookForUpdate(true);
    setBusy(null);
    if (found === 'new') router.push('/update');
    else if (found === 'newest') showBanner('You have the newest version.');
    else showBanner('Can’t look for updates right now. Check your connection and try again.', 'danger', 5000);
  };

  const exportData = async () => {
    setBusy('export');
    try {
      const data = await api.exportData();
      const file = new File(Paths.cache, `deepwork-export-${new Date().toISOString().slice(0, 10)}.json`);
      if (file.exists) file.delete();
      file.create();
      await file.write(JSON.stringify(data, null, 2));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Your DeepWork data' });
      } else {
        showBanner('Export saved.');
      }
    } catch (err) {
      showBanner(errorMessage(err), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const deleteAccount = async () => {
    setBusy('delete');
    try {
      await api.deleteAccount();
      await forgetAccount();
      router.replace('/onboarding');
    } catch (err) {
      showBanner(errorMessage(err), 'danger');
      setBusy(null);
    }
  };

  const version = installedVersion()?.version ?? Constants.expoConfig?.version ?? '';
  const assistantReady = health.data?.llm?.configured && health.data.speech_to_text?.configured;
  const toggle = (label: string, value: boolean, change: (value: boolean) => void) => <Switch label={label} value={value} onChange={change} />;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 16, paddingHorizontal: screenPadding, paddingBottom: TAB_BAR_SPACE + insets.bottom + 16, gap: 18 }}>
        <T variant="h1">Settings</T>

        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Avatar name={p.display_name || 'You'} size={52} />
          <View style={{ flex: 1 }}>
            <T variant="label" style={{ fontSize: 17 }}>
              {p.display_name || 'Add your name'}
            </T>
            <T variant="caption" tone="secondary">{`${p.timezone} · ${zoneLabel(p.timezone)}`}</T>
          </View>
          <IconButton icon="pencil" label="Edit profile" onPress={() => setPage('profile')} />
        </Card>

        <Group title="Notifications and calls">
          {checks ? (
            <Row
              icon={missing ? 'alert' : 'shield'}
              danger={missing > 0}
              label="Phone setup"
              caption={missing ? `${missing} thing${missing === 1 ? '' : 's'} can keep your phone quiet. Tests and what rang.` : 'Everything in order. Tests and what rang.'}
              onPress={() => router.push('/setup')}
            />
          ) : null}
          <Row
            icon="bell"
            label="Notifications and calls"
            caption={on ? undefined : 'Off: your phone stays quiet about your schedule'}
            right={toggle('Notifications and calls', on, (v) => save({ notifications_enabled: v }))}
          />
          {on ? <Row label="Notification" caption="For your schedule and your reminders" value={before(p.default_lead_min)} onPress={() => setPage('lead')} /> : null}
          {on ? (
            <Row
              label="Call me about"
              below={
                <Segmented
                  compact
                  value={p.call_for}
                  onChange={(call_for) => save({ call_for })}
                  options={[
                    { value: 'all', label: 'Everything' },
                    { value: 'focus', label: 'Deep work' },
                    { value: 'off', label: 'Nothing' },
                  ]}
                />
              }
            />
          ) : null}
          {on && p.call_for !== 'off' ? <Row label="Call" caption="Rings and tells you what is next" value={before(p.default_call_min)} onPress={() => setPage('call')} /> : null}
          {on && p.call_for !== 'off' ? (
            <Row
              label="When to call"
              below={
                <Segmented
                  compact
                  value={p.call_mode}
                  onChange={(call_mode) => save({ call_mode })}
                  options={[
                    { value: 'always', label: 'Every time' },
                    { value: 'missed', label: 'If I miss the notification' },
                  ]}
                />
              }
            />
          ) : null}
          {on ? <Row icon="alarm" label="My own reminders" caption="“Call me at 5 about the doctor”" value={mine ? String(mine) : undefined} onPress={() => router.push('/reminders')} /> : null}
        </Group>

        {on ? (
          <Group title="Your day">
            <Row icon="phone" label="Daily call" caption="Rings and tells you your schedule, on days with something planned" value={at(p.daily_call_at)} onPress={() => setPage('daily')} />
            <Row label="Morning note" caption="What the day holds" value={at(p.briefing_at)} onPress={() => setPage('briefing')} />
            <Row label="Evening review" caption="What got done, and what comes tomorrow" value={at(p.evening_at)} onPress={() => setPage('evening')} />
            <Row label="Quiet hours" caption={`No follow-up questions from ${clock(p.quiet_start)} to ${clock(p.quiet_end)}`} onPress={() => setPage('quiet')} />
          </Group>
        ) : null}

        {on && checks ? (
          <Group title="On this phone">
            <Row label="Ring on silent" caption="Calls ring aloud even when the phone is silent" right={toggle('Ring on silent', phone.ringOnSilent, (ringOnSilent) => savePhone({ ringOnSilent }))} />
            <Row label="Call a second time" caption="5 minutes later, if you did not answer" right={toggle('Call a second time', phone.callTwice, (callTwice) => savePhone({ callTwice }))} />
            <Row label="Hide titles" caption="Shows “Focus session” on the lock screen" right={toggle('Hide titles', p.hide_titles, (hide_titles) => save({ hide_titles }))} />
          </Group>
        ) : null}

        <Group title="Planning">
          <Row icon="calendar" label="My schedule" value={clashes ? `${clashes} clash${clashes === 1 ? '' : 'es'}` : 'No overlaps'} onPress={() => router.push('/schedule')} />
          <Row icon="target" label="Weekly target" caption="Hours of deep work" value={p.weekly_target_min ? durationLabel(p.weekly_target_min) : 'None'} onPress={() => setPage('target')} />
          <Row icon="mic" label="Assistant applies by itself" caption="Only when every check passes" right={toggle('Assistant applies by itself', p.assistant_auto_apply, (assistant_auto_apply) => save({ assistant_auto_apply }))} />
          <Row icon="speaker" label="Speak replies" caption="The assistant answers out loud" right={toggle('Speak replies', p.speak_replies, (speak_replies) => save({ speak_replies }))} />
        </Group>

        <Group title="Language and look">
          <Row
            label="Language"
            caption="Notifications, calls and the assistant"
            below={
              <Segmented
                compact
                value={p.language}
                onChange={(language) => save({ language })}
                options={[
                  { value: 'en', label: 'English' },
                  { value: 'ur-Latn', label: 'Roman Urdu' },
                ]}
              />
            }
          />
          <Row
            label="Theme"
            below={
              <Segmented<ThemePreference>
                compact
                value={p.theme}
                onChange={(theme) => {
                  setTheme(theme);
                  save({ theme });
                }}
                options={[
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                  { value: 'auto', label: 'Auto' },
                ]}
              />
            }
          />
        </Group>

        <Group title="This app">
          <Row
            icon="download"
            label={newer ? `DeepWork ${newer.version} is ready` : 'Look for updates'}
            caption={`You have version ${version}`}
            value={busy === 'update' ? 'Looking…' : undefined}
            onPress={busy ? undefined : newer ? () => router.push('/update') : lookNow}
          />
        </Group>

        <Group title="Your data">
          <Row icon="download" label="Export everything (JSON)" caption="A copy of all your goals and sessions" onPress={busy ? undefined : exportData} value={busy === 'export' ? 'Preparing…' : undefined} />
          <Row icon="shield" label="Privacy policy" onPress={() => router.push('/privacy')} />
          <Row label="Delete all my data" danger onPress={() => setPage('delete')} />
        </Group>

        <T variant="caption" tone="secondary" align="center">
          {`DeepWork ${version} · Assistant ${health.isLoading ? 'checking…' : assistantReady ? 'ready' : health.error ? 'not reachable right now' : 'not set up yet'}`}
        </T>
      </ScrollView>
      <TopShade />

      <MinutesSheet
        visible={page === 'lead'}
        onClose={close}
        title="How long before should your phone notify you?"
        hint="The usual time. Anything on your schedule and every reminder can have its own."
        value={p.default_lead_min}
        onChange={(m) => save({ default_lead_min: m ?? 0 })}
      />
      <MinutesSheet
        visible={page === 'call'}
        onClose={close}
        title="How long before should it call you?"
        hint="The usual time. Anything on your schedule and every reminder can have its own."
        value={p.default_call_min}
        onChange={(m) => save({ default_call_min: m ?? 0 })}
      />
      <TimeSheet
        visible={page === 'daily'}
        onClose={close}
        title="When should I call you?"
        hint="DeepWork rings, tells you what is on your plan and changes it if you say so. Early in the day it tells today, late in the evening tomorrow."
        value={hhmm(p.daily_call_at ?? '08:00')}
        onChange={(daily_call_at) => save({ daily_call_at }, `DeepWork calls you at ${clock(daily_call_at)}.`)}
        onOff={p.daily_call_at ? () => save({ daily_call_at: null }) : undefined}
      />
      <TimeSheet
        visible={page === 'briefing'}
        onClose={close}
        title="Morning note"
        hint="A short note on days with something planned: how much, and when the first starts."
        value={hhmm(p.briefing_at ?? '07:30')}
        onChange={(briefing_at) => save({ briefing_at })}
        onOff={p.briefing_at ? () => save({ briefing_at: null }) : undefined}
      />
      <TimeSheet
        visible={page === 'evening'}
        onClose={close}
        title="Evening review"
        hint="A short note about what is still open today and what comes tomorrow."
        value={hhmm(p.evening_at ?? '21:30')}
        onChange={(evening_at) => save({ evening_at })}
        onOff={p.evening_at ? () => save({ evening_at: null }) : undefined}
      />
      <DurationSheet
        visible={page === 'target'}
        onClose={close}
        title="Deep work in a week"
        hint="Today and Insights show how far you are."
        value={p.weekly_target_min ?? 10 * 60}
        presets={[300, 600, 900, 1200, 1500]}
        min={30}
        max={6000}
        onChange={(weekly_target_min) => save({ weekly_target_min })}
      />

      <Sheet visible={page === 'profile'} onClose={close}>
        <T variant="h2">Your profile</T>
        <Field label="Name" value={name} onChangeText={setName} placeholder="Your name" hint="Calls greet you with it." autoFocus />
        {deviceTz !== p.timezone ? (
          <Button
            label={`Use this phone's time zone (${deviceTz})`}
            variant="secondary"
            onPress={() => {
              save({ timezone: deviceTz }, 'Time zone updated. Sessions keep their local times.');
              close();
            }}
          />
        ) : (
          <T variant="caption" tone="secondary">{`Time zone: ${p.timezone}, same as this phone.`}</T>
        )}
        <Button
          label="Save"
          disabled={!name.trim()}
          onPress={() => {
            save({ display_name: name.trim() });
            close();
          }}
        />
      </Sheet>

      <Sheet visible={page === 'quiet'} onClose={close}>
        <T variant="h2">Quiet hours</T>
        <T tone="secondary">Follow-up questions and deadline notes wait until this time is over. Your notifications and calls still come.</T>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <TimeTile label="From" value={quiet.start} onChange={(start) => setQuiet({ ...quiet, start })} />
          <TimeTile label="Until" value={quiet.end} onChange={(end) => setQuiet({ ...quiet, end })} />
        </View>
        <Button
          label="Save"
          onPress={() => {
            save({ quiet_start: quiet.start, quiet_end: quiet.end });
            close();
          }}
        />
      </Sheet>

      <Sheet visible={page === 'delete'} onClose={close}>
        <T variant="h2">Delete all my data</T>
        <T tone="secondary">
          This removes your schedule, goals, sessions, reminders and assistant history from DeepWork, right away, and the app starts fresh. It can&apos;t be undone. Export first if you want a copy.
        </T>
        <Field label="Type DELETE to confirm" value={confirm} onChangeText={setConfirm} autoCapitalize="characters" />
        <Button label="Delete everything" variant="danger" disabled={confirm.trim() !== 'DELETE'} loading={busy === 'delete'} onPress={deleteAccount} />
      </Sheet>
    </View>
  );
}
