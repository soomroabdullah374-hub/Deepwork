// Phone setup: every switch on this phone that decides whether reminders and calls come, a
// test of both, and what became of the last ones.

import { requestRecordingPermissionsAsync } from 'expo-audio';
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { askNotifications, openSetting, phoneAvailable, type SettingPage } from '../../../modules/deepwork-call';
import { testIn, usePhoneSetup, useRingLog } from '@/features/phone';
import { StoryList } from '@/features/rings';
import { showBanner } from '@/lib/banner';
import { goBack } from '@/lib/nav';
import { phonePrefs, setPhonePrefs, usePhonePrefs } from '@/lib/prefs';
import { useLoadedState } from '@/lib/queries';
import { phoneHints, ringStories, ringTrouble, type SetupStep } from '@/lib/setup';
import { useTheme } from '@/lib/theme';
import { Button, Card, Icon, ProgressBar, Screen, SectionTitle, T, TopBar } from '@/ui';

const tick = (id: string) => setPhonePrefs({ ticked: [...new Set([...phonePrefs().ticked, id])] });

function open(page: SettingPage) {
  if (openSetting(page) === 'none') showBanner('This page could not be opened. You find it in your phone’s Settings.', 'danger', 5000);
}

/** The two that Android lets an app ask for directly; after two refusals only Settings helps. */
async function allow(step: SetupStep) {
  if (step.id === 'notifications') {
    const answer = await askNotifications();
    if (!answer.granted && !answer.canAskAgain) open('notifications');
  } else if (step.id === 'microphone') {
    const answer = await requestRecordingPermissionsAsync();
    if (!answer.granted && !answer.canAskAgain) open('app');
  } else {
    open(step.page);
  }
}

function Step({ step, first, look }: { step: SetupStep; first: boolean; look: () => void }) {
  const { c } = useTheme();
  const ok = step.state === 'ok';
  const color = ok ? c.success : step.must ? c.danger : c.textSecondary;
  const press = () => allow(step).then(look, look);
  if (ok) {
    return (
      <Pressable
        onPress={() => open(step.page)}
        accessibilityRole="button"
        accessibilityLabel={`${step.title}, done. Open the setting`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 16, borderTopWidth: first ? 0 : 1, borderColor: c.line }}
      >
        <Icon name="check" size={20} color={color} strokeWidth={2.6} />
        <T style={{ flex: 1 }}>{step.title}</T>
        <Icon name="chevronRight" size={16} color={c.textSecondary} />
      </Pressable>
    );
  }
  return (
    <View style={{ gap: 10, padding: 16, borderTopWidth: first ? 0 : 1, borderColor: c.line }}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Icon name={step.state === 'ask' ? 'question' : 'alert'} size={20} color={color} />
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="label" style={{ fontSize: 15 }}>
            {step.title}
          </T>
          <T variant="bodySm" tone="secondary">
            {step.why}
          </T>
          <T variant="bodySm">{step.how}</T>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button label={step.id === 'notifications' || step.id === 'microphone' ? 'Allow' : 'Open the page'} compact style={{ flex: 1 }} onPress={press} />
        {step.state === 'ask' ? <Button label="It is on" icon="check" variant="secondary" compact style={{ flex: 1 }} onPress={() => tick(step.id)} /> : null}
      </View>
    </View>
  );
}

function Tests() {
  const urdu = useLoadedState().profile.language === 'ur-Latn';
  const [test, setTest] = useState<{ mode: 'notify' | 'call'; left: number } | null>(null);
  const running = test !== null;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTest((now) => (now && now.left > 1 ? { ...now, left: now.left - 1 } : null)), 1000);
    return () => clearInterval(t);
  }, [running]);
  const begin = (mode: 'notify' | 'call') => {
    testIn(10, mode, urdu);
    setTest({ mode, left: 10 });
  };
  return (
    <Card style={{ gap: 12 }}>
      <T variant="cardTitle">Try it</T>
      <T variant="bodySm" tone="secondary">
        {test
          ? `Your phone ${test.mode === 'call' ? 'rings' : 'reminds you'} in ${test.left} s. Lock it now and wait.`
          : 'Comes 10 seconds later, the same way as a real one. Lock your phone to see it as you will at home.'}
      </T>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button label="Test reminder" icon="bell" variant="secondary" compact disabled={running} style={{ flex: 1 }} onPress={() => begin('notify')} />
        <Button label="Test call" icon="phone" compact disabled={running} style={{ flex: 1 }} onPress={() => begin('call')} />
      </View>
    </Card>
  );
}

export default function Setup() {
  const { c } = useTheme();
  const { profile } = useLoadedState();
  const { checks, steps, missing, look } = usePhoneSetup();
  const { ringOnSilent } = usePhonePrefs();
  const log = useRingLog();
  const [all, setAll] = useState(false);
  const [now] = useState(() => Date.now());
  const stories = ringStories(log);
  const trouble = ringTrouble(log, now);
  const done = steps.filter((s) => s.state === 'ok').length;
  const hints = checks ? phoneHints(checks, ringOnSilent) : [];

  return (
    <Screen
      footer={
        <Button
          label={missing ? 'Finish later' : 'Done'}
          variant={missing ? 'secondary' : 'primary'}
          onPress={() => {
            setPhonePrefs({ setupLater: Date.now() });
            goBack();
          }}
        />
      }
    >
      <TopBar title="Phone setup" />
      <View style={{ gap: 4 }}>
        <T variant="h1">{missing ? 'Make sure it rings.' : 'Your phone is ready.'}</T>
        <T tone="secondary">
          {missing
            ? 'Phones quietly stop apps to save battery. With these switches your reminders and calls come on time.'
            : 'Reminders and calls come by themselves, also with the app closed and without internet.'}
        </T>
      </View>

      {!phoneAvailable ? <T tone="danger">Reminders and calls work on Android phones.</T> : null}

      {trouble ? (
        <Card tone="danger" style={{ gap: 10 }}>
          <T variant="label">
            {trouble.kind === 'stopped'
              ? `Your phone held DeepWork back ${trouble.times === 1 ? 'once' : `${trouble.times} times`} in the last three days.`
              : `${trouble.times === 1 ? 'One reminder' : `${trouble.times} reminders`} could not be shown in the last three days.`}
          </T>
          <T variant="bodySm" tone="secondary">
            {trouble.kind === 'stopped' ? 'Autostart and the battery switches are the usual reason. Go through them once more.' : 'Notifications were off. Check them below.'}
          </T>
          {trouble.kind === 'stopped' && missing === 0 ? (
            <Button label="Check them again" variant="secondary" compact onPress={() => setPhonePrefs({ ticked: [] })} />
          ) : null}
        </Card>
      ) : null}

      {steps.length ? (
        <>
          <View style={{ gap: 8 }}>
            <ProgressBar progress={done / steps.length} />
            <T variant="caption" tone="secondary">{`${done} of ${steps.length} in order`}</T>
          </View>
          <Card padded={false}>
            {[...steps.filter((s) => s.state !== 'ok'), ...steps.filter((s) => s.state === 'ok')].map((s, i) => (
              <Step key={s.id} step={s} first={i === 0} look={look} />
            ))}
          </Card>
        </>
      ) : null}

      {hints.map((h) => (
        <Card key={h.id} onPress={() => open(h.page)} accessibilityLabel={h.text}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <Icon name="speaker" size={20} color={c.mark} />
            <T variant="bodySm" style={{ flex: 1 }}>
              {h.text}
            </T>
            <Icon name="chevronRight" size={16} color={c.textSecondary} />
          </View>
        </Card>
      ))}

      {phoneAvailable ? <Tests /> : null}

      {stories.length ? (
        <>
          <SectionTitle right={stories.length > 6 ? <Button label={all ? 'Less' : 'All'} variant="link" onPress={() => setAll(!all)} /> : undefined}>What your phone did</SectionTitle>
          <Card>
            <StoryList stories={all ? stories : stories.slice(0, 6)} tz={profile.timezone} titles />
          </Card>
        </>
      ) : null}
    </Screen>
  );
}
