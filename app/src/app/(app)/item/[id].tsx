// Everything about one thing on the calendar: when it is, what the phone will do for it, and
// what can be done with it. Tapped reminders open here, and every block on the schedule.

import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';
import { ringHistory } from '../../../../modules/deepwork-call';
import { AlertTiles } from '@/features/pickers';
import { RingList, StoryList } from '@/features/rings';
import { FinishSheet, RATINGS, SkipSheet } from '@/features/session-sheets';
import type { BlockAction, PendingAction } from '@/lib/actions';
import { alertTimes, callsFor, shownTitle } from '@/lib/agenda';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { clockAt, clockRange } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { currentMilestone, daysPhrase, goalById } from '@/lib/model';
import { goBack } from '@/lib/nav';
import { useChange, useLoadedState, useNow, useWeek } from '@/lib/queries';
import { ringsAhead } from '@/lib/rings';
import { whyNot } from '@/lib/session';
import { ringStories } from '@/lib/setup';
import { act } from '@/lib/sync';
import { fonts, useTheme } from '@/lib/theme';
import { dayLabel, lengthLabel, localDate, minutesBetween, relativeIn } from '@/lib/time';
import type { Block } from '@/lib/types';
import { Button, Card, Field, Icon, type IconName, Loading, Screen, SectionTitle, Sheet, T, TopBar } from '@/ui';

function status(b: Block, now: Date): { text: string; tone: 'mark' | 'danger' | 'success' | 'secondary' } {
  const over = new Date(b.ends_at) <= now;
  const begun = new Date(b.starts_at) <= now;
  switch (b.status) {
    case 'in_progress':
      return { text: 'Running', tone: 'mark' };
    case 'done':
      return { text: 'Done', tone: 'success' };
    case 'missed':
      return { text: 'Missed', tone: 'danger' };
    case 'skipped':
      return { text: 'Skipped', tone: 'secondary' };
    case 'cancelled':
      return { text: 'Removed', tone: 'secondary' };
    default:
      if (over) return b.kind === 'session' ? { text: 'Not started', tone: 'danger' } : { text: 'Over', tone: 'secondary' };
      if (begun) return { text: 'Now', tone: 'mark' };
      return { text: relativeIn(now, new Date(b.starts_at)), tone: 'mark' };
  }
}

function Action({ icon, label, hint, danger, onPress }: { icon: IconName; label: string; hint?: string; danger?: boolean; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
    >
      <Icon name={icon} size={20} color={danger ? c.danger : c.text} />
      <View style={{ flex: 1 }}>
        <T variant="label" tone={danger ? 'danger' : 'text'} style={{ fontSize: 15 }}>
          {label}
        </T>
        {hint ? (
          <T variant="caption" tone="secondary">
            {hint}
          </T>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Rows in one card with lines between them. */
function Actions({ children }: { children: ReactNode[] }) {
  const { c } = useTheme();
  const rows = children.filter(Boolean);
  if (!rows.length) return null;
  return (
    <Card padded={false}>
      {rows.map((row, i) => (
        <View key={i} style={{ borderTopWidth: i ? 1 : 0, borderColor: c.line }}>
          {row}
        </View>
      ))}
    </Card>
  );
}

/** A note to yourself, saved with the button that appears while it differs. */
function Note({ block, onSave }: { block: Block; onSave: (note: string | null) => void }) {
  const [text, setText] = useState(block.note ?? '');
  const changed = text.trim() !== (block.note ?? '');
  return (
    <View style={{ gap: 8 }}>
      <Field
        label="Note for this one · optional"
        value={text}
        onChangeText={(t) => setText(t.slice(0, 280))}
        placeholder="Bring the notebook, start with chapter 3…"
        hint="Your reminder shows it."
        multiline
      />
      {changed ? <Button label="Save note" variant="secondary" compact onPress={() => onSave(text.trim() || null)} /> : null}
    </View>
  );
}

function Details({ block, now }: { block: Block; now: Date }) {
  const { c } = useTheme();
  const state = useLoadedState();
  const { profile } = state;
  const tz = profile.timezone;
  const [sheet, setSheet] = useState<null | 'finish' | 'skip' | 'delete'>(null);
  const removeSeries = useChange((id: string) => api.deleteCommitment(id));

  const session = block.kind === 'session';
  const goal = goalById(state, block.goal_id);
  const step = goal ? currentMilestone(goal) : null;
  const series = state.commitments.find((x) => x.id === block.commitment_id);
  const title = shownTitle(block, profile);
  const day = localDate(block.starts_at, tz);
  const start = new Date(block.starts_at);
  const over = new Date(block.ends_at) <= now;
  const open = block.status === 'planned' || block.status === 'snoozed';
  const late = block.status === 'missed' || (open && over);
  const s = status(block, now);
  const minutes = minutesBetween(block.starts_at, block.ends_at);

  const times = alertTimes(state, { ...block, lead_min: null, call_lead_min: null });
  const rings = ringsAhead(state, now).filter((r) => r.block_id === block.id);
  const past = ringStories(ringHistory().filter((e) => e.id.includes(block.id))).slice(0, 8);

  const change = async (action: BlockAction, body: PendingAction['body'], message: string, leave = false) => {
    try {
      await act(block.id, action, body);
      showBanner(message);
      if (leave) goBack();
    } catch (err) {
      showBanner(whyNot(err, profile), 'danger', 5000);
    }
  };
  const putBack = async () => {
    // a time that has passed can only be moved from here
    await change('restore', { status: over && session ? 'missed' : 'planned' }, over ? 'Put back. Pick a new time for it.' : 'Back on your schedule.');
    // the note of a skipped one was the reason
    if (block.status === 'skipped' && block.note) await act(block.id, 'note', { note: null }).catch(() => undefined);
  };
  const move = () => router.push({ pathname: '/move/[id]', params: { id: block.id } });
  const timer = (start: boolean) => router.push({ pathname: '/focus/[id]', params: start ? { id: block.id, start: '1' } : { id: block.id } });

  return (
    <Screen>
      <TopBar />
      <View style={{ gap: 6 }}>
        <T variant="eyebrow" tone={s.tone}>
          {s.text}
        </T>
        <T variant="h1">{title}</T>
        <T tone="secondary">
          {`${dayLabel(day)} · `}
          <T tone="secondary" style={{ fontFamily: fonts.mono, fontSize: 14 }}>
            {clockRange(block.starts_at, block.ends_at, tz)}
          </T>
          {` · ${lengthLabel(minutes)}`}
        </T>
        {series?.note && !profile.hide_titles ? <T tone="secondary">{series.note}</T> : null}
      </View>

      {goal ? (
        <Card onPress={() => router.push({ pathname: '/goal/[id]', params: { id: goal.id } })} accessibilityLabel={`Goal: ${goal.title}`}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Icon name="target" size={20} color={c.mark} />
            <View style={{ flex: 1 }}>
              <T variant="caption" tone="secondary">
                {step ? 'Next step' : 'Goal'}
              </T>
              <T variant="label">{step?.title ?? goal.title}</T>
            </View>
            <Icon name="chevronRight" size={18} color={c.textSecondary} />
          </View>
        </Card>
      ) : null}

      {block.status === 'done' ? (
        <Card style={{ gap: 8 }}>
          <T variant="h2">{`${block.minutes_done ?? minutes} min of deep work`}</T>
          {block.started_at && block.finished_at ? (
            <T variant="bodySm" tone="secondary">{`From ${clockAt(block.started_at, tz)} to ${clockAt(block.finished_at, tz)}`}</T>
          ) : null}
          {block.rating ? <T variant="bodySm">{`${RATINGS[block.rating - 1]} (${block.rating} of 5)`}</T> : null}
          {block.note ? <T variant="bodySm">{block.note}</T> : null}
        </Card>
      ) : null}
      {block.status === 'skipped' && block.note ? (
        <Card>
          <T variant="caption" tone="secondary">
            Why
          </T>
          <T>{block.note}</T>
        </Card>
      ) : null}

      {session && block.status === 'in_progress' ? (
        <>
          <Button label="Open the timer" icon="play" onPress={() => timer(false)} />
          <Button label="Finish" icon="check" variant="secondary" onPress={() => setSheet('finish')} />
        </>
      ) : null}
      {session && open && !over ? (
        <View style={{ gap: 6 }}>
          <Button label="Start now" icon="play" onPress={() => timer(true)} />
          {start.getTime() - now.getTime() > 60 * 60_000 ? (
            <T variant="caption" tone="secondary" align="center">{`It then runs now for ${lengthLabel(minutes)}, not ${relativeIn(now, start)}.`}</T>
          ) : null}
        </View>
      ) : null}
      {session && late ? (
        <>
          <Button label="Move it to a free time" icon="retry" onPress={move} />
          <Button label="Start it now" icon="play" variant="secondary" onPress={() => timer(true)} />
        </>
      ) : null}

      <Actions>
        {[
          open && !over ? <Action key="later" icon="alarm" label="10 minutes later" onPress={() => change('snooze', { minutes: 10 }, 'Moved 10 minutes.')} /> : null,
          open && !over ? <Action key="move" icon="calendar" label="Move to another time" hint={series && !series.one_off_date ? 'Just this one' : undefined} onPress={move} /> : null,
          session && late ? <Action key="did" icon="check" label="I did it" hint="Save it as done" onPress={() => setSheet('finish')} /> : null,
          session && (open || late) ? <Action key="skip" icon="arrowRight" label="Skip it" hint="With a reason, if you like" onPress={() => setSheet('skip')} /> : null,
          block.status === 'done' ? <Action key="change" icon="pencil" label="Change minutes, focus or note" onPress={() => setSheet('finish')} /> : null,
          block.status === 'done' ? <Action key="undone" icon="retry" label="Not done after all" onPress={putBack} /> : null,
          block.status === 'skipped' || block.status === 'cancelled' ? <Action key="back" icon="retry" label="Put it back" onPress={putBack} /> : null,
          open || block.status === 'missed' ? (
            <Action key="remove" icon="x" label={series && !series.one_off_date ? 'Remove just this one' : 'Remove it'} hint={session ? 'It counts neither as done nor as skipped' : undefined} onPress={() => change('cancel', {}, 'Removed from your schedule.', true)} />
          ) : null,
        ]}
      </Actions>

      {open && start > now ? (
        <>
          <SectionTitle>Reminders</SectionTitle>
          <AlertTiles
            lead={block.lead_min}
            call={block.call_lead_min}
            usual={times}
            callMode={profile.call_mode}
            onChange={(t) => change('alerts', t, 'Changed for this one only.')}
          />
          {!profile.notifications_enabled ? (
            <T tone="danger">Reminders and calls are off in Settings, so nothing will ring for this.</T>
          ) : rings.length ? (
            <Card style={{ gap: 12 }}>
              <T variant="label">What your phone will do</T>
              <RingList rings={rings} tz={tz} today={day} />
              {!callsFor(profile, block) ? (
                <T variant="caption" tone="secondary">{profile.call_for === 'off' ? 'Calls are off in Settings.' : 'Calls only ring for focus sessions (Settings).'}</T>
              ) : null}
            </Card>
          ) : null}
        </>
      ) : null}
      {open || block.status === 'in_progress' ? (
        <Note key={block.id} block={block} onSave={(note) => change('note', { note }, note ? 'Note saved.' : 'Note removed.')} />
      ) : null}

      {past.length ? (
        <>
          <SectionTitle>What your phone did</SectionTitle>
          <Card>
            <StoryList stories={past} tz={tz} />
          </Card>
        </>
      ) : null}

      {series && !(series.one_off_date && over) ? (
        <>
          <SectionTitle>{series.one_off_date ? 'This commitment' : daysPhrase(series.weekdays)}</SectionTitle>
          <Actions>
            {[
              <Action key="edit" icon="pencil" label={series.one_off_date ? 'Edit it' : 'Edit every week'} hint="Name, days, time and reminders" onPress={() => router.replace({ pathname: '/commitment', params: { id: series.id } })} />,
              <Action key="delete" icon="trash" danger label={series.one_off_date ? 'Delete it' : 'Delete every week'} onPress={() => setSheet('delete')} />,
            ]}
          </Actions>
        </>
      ) : null}

      <FinishSheet
        block={block}
        visible={sheet === 'finish'}
        title={block.status === 'done' ? 'How did it go?' : undefined}
        onClose={() => setSheet(null)}
        onDone={(message) => {
          setSheet(null);
          showBanner(message);
        }}
      />
      <SkipSheet
        block={block}
        visible={sheet === 'skip'}
        onClose={() => setSheet(null)}
        onDone={(message) => {
          setSheet(null);
          showBanner(message);
        }}
      />
      <Sheet visible={sheet === 'delete'} onClose={() => setSheet(null)}>
        <T variant="h2">{series?.one_off_date ? `Delete ${title}?` : `Delete ${title} from every week?`}</T>
        <T tone="secondary">All its coming times go. Deep work you already did stays in your insights.</T>
        <Button
          label="Delete"
          variant="danger"
          loading={removeSeries.isPending}
          onPress={() =>
            series &&
            removeSeries.mutate(series.id, {
              onSuccess: () => {
                setSheet(null);
                showBanner(`${title} deleted.`);
                goBack();
              },
              onError: (e) => {
                setSheet(null);
                showBanner(errorMessage(e), 'danger');
              },
            })
          }
        />
        <Button label="Keep it" variant="secondary" onPress={() => setSheet(null)} />
      </Sheet>
    </Screen>
  );
}

export default function Item() {
  const { id, week } = useLocalSearchParams<{ id: string; week?: string }>();
  const state = useLoadedState();
  const now = useNow();
  const saved = state.blocks.find((b) => b.id === id);
  // opened from a week on the schedule that is not saved on the phone
  const other = useWeek(week ?? '', state.profile.timezone, !saved && Boolean(week));
  const block = saved ?? other.data?.find((b) => b.id === id);
  if (block) return <Details block={block} now={now} />;
  if (other.isLoading) return <Loading />;
  return (
    <Screen>
      <TopBar />
      <T variant="h2">This is not on your schedule any more.</T>
      <Button label="Open my schedule" variant="secondary" onPress={() => router.replace('/schedule')} />
    </Screen>
  );
}
