// A new version of the app: what is in it, and the way to get it.

import { useEffect } from 'react';
import { View } from 'react-native';
import { installedVersion } from '../../../modules/deepwork-call';
import { lookForUpdate, megabytes, startUpdate, type UpdateState, useUpdate } from '@/lib/update';
import { useTheme } from '@/lib/theme';
import { Button, Card, Icon, ProgressBar, Screen, SectionTitle, T, TopBar } from '@/ui';

const PROBLEMS: Record<NonNullable<UpdateState['problem']>, string> = {
  offline: 'The download stopped. Check your internet and go on: it continues where it was.',
  space: 'Your phone is too full for the new version. Free some space, then try again.',
  damaged: 'The file did not arrive in one piece, so DeepWork threw it away. Please try again.',
  page: 'Android’s page for updates did not open. Please try again.',
};

export default function Update() {
  const { c } = useTheme();
  const { next, byItself, step, part, problem } = useUpdate();
  const mine = installedVersion()?.version;
  useEffect(() => {
    void lookForUpdate();
  }, []);

  if (!next) {
    return (
      <Screen>
        <TopBar title="Update" />
        <View style={{ gap: 4 }}>
          <T variant="h1">You’re up to date.</T>
          <T tone="secondary">{mine ? `DeepWork ${mine} is the newest version.` : 'This is the newest version of DeepWork.'}</T>
        </View>
      </Screen>
    );
  }

  const fetching = step === 'fetching';
  return (
    <Screen
      footer={
        <Button
          label={fetching ? (part < 1 ? 'Downloading…' : 'Checking…') : step === 'ready' ? 'Install' : problem ? 'Try again' : `Update now (${megabytes(next.size)})`}
          icon={fetching ? undefined : 'download'}
          disabled={fetching}
          onPress={() => void startUpdate()}
        />
      }
    >
      <TopBar title="Update" />
      <View style={{ gap: 4 }}>
        <T variant="h1">{`DeepWork ${next.version} is ready.`}</T>
        <T tone="secondary">{`${mine ? `You have ${mine}. ` : ''}Your plan, reminders and calls stay as they are.`}</T>
      </View>

      {fetching ? (
        <View style={{ gap: 8 }} accessibilityLabel={`${Math.round(part * 100)} percent downloaded`}>
          <ProgressBar progress={part} />
          <T variant="caption" tone="secondary">{`${Math.round((part * next.size) / 1_000_000)} of ${megabytes(next.size)}`}</T>
        </View>
      ) : null}
      {problem ? (
        <Card tone="danger">
          <T variant="bodySm">{PROBLEMS[problem]}</T>
        </Card>
      ) : null}
      {step === 'ready' && !problem ? (
        <Card style={{ gap: 6 }}>
          <T variant="label">Android asks before it updates</T>
          <T variant="bodySm" tone="secondary">
            Tap Update or Install on its page. The first time it may say that DeepWork is not allowed to install apps: then open Settings there, turn on “Allow from this source” and go back.
          </T>
        </Card>
      ) : null}

      {next.news.length ? (
        <>
          <SectionTitle>What’s new</SectionTitle>
          <Card style={{ gap: 12 }}>
            {next.news.map((line) => (
              <View key={line} style={{ flexDirection: 'row', gap: 12 }}>
                <Icon name="check" size={18} color={c.success} strokeWidth={2.4} />
                <T style={{ flex: 1 }}>{line}</T>
              </View>
            ))}
          </Card>
        </>
      ) : null}
      {byItself && step === 'none' ? (
        <T variant="bodySm" tone="secondary">
          You can also just wait: it comes by itself when your phone is on Wi-Fi and not in use.
        </T>
      ) : null}
    </Screen>
  );
}
