// [05] Goal detail: progress, where it is heading, what comes next, the plan as a stepper, and
// what was done.

import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, View } from 'react-native';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { clockAt, clockRange } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { deadlineIn, goalProgress, goalSessions, milestonesDone, plannedMinutes, startsLater } from '@/lib/model';
import { useGoBack } from '@/lib/nav';
import { type Outlook, outlook } from '@/lib/outlook';
import { useChange, useLoadedState, useNow } from '@/lib/queries';
import { type Ring, ringsAhead } from '@/lib/rings';
import { fonts, useTheme } from '@/lib/theme';
import { dayLabel, lengthLabel, localDate, mondayOf, MONTHS_SHORT, shortDate, WEEKDAYS_SHORT, weekdayOf } from '@/lib/time';
import type { Block, Goal, GoalStatus, Milestone } from '@/lib/types';
import { Button, Card, Icon, IconButton, onInk, ProgressRing, Row, Rows, Screen, SectionTitle, T, TopBar } from '@/ui';

function Step({ m, state, last, onToggle }: { m: Milestone; state: 'done' | 'current' | 'next'; last: boolean; onToggle: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: state === 'done' }}
      accessibilityLabel={`${m.title}${state === 'current' ? ', in progress' : ''}`}
      style={{ flexDirection: 'row', gap: 14, minHeight: 44 }}
    >
      <View style={{ alignItems: 'center', width: 24 }}>
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: 12,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: state === 'done' ? c.success : 'transparent',
            borderWidth: state === 'done' ? 0 : 2,
            borderColor: state === 'current' ? c.mark : c.lineStrong,
          }}
        >
          {state === 'done' ? <Icon name="check" size={14} color="#FAF9F5" strokeWidth={2.6} /> : null}
          {state === 'current' ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.mark }} /> : null}
        </View>
        {!last ? <View style={{ flex: 1, width: 2, backgroundColor: state === 'done' ? c.success : c.line, marginVertical: 2 }} /> : null}
      </View>
      <View style={{ flex: 1, paddingBottom: 14 }}>
        <T variant="body" tone={state === 'done' ? 'secondary' : 'text'} style={{ fontFamily: state === 'current' ? fonts.uiBold : fonts.ui }}>
          {m.title}
        </T>
        {state === 'current' ? (
          <T variant="caption" tone="mark">
            In progress
          </T>
        ) : null}
      </View>
    </Pressable>
  );
}

function StatusPill({ b }: { b: Block }) {
  const { c } = useTheme();
  const map: Record<string, { label: string; bg: string; fg: string; border?: string }> = {
    done: { label: 'Done', bg: c.success, fg: '#FAF9F5' },
    missed: { label: 'Missed', bg: 'transparent', fg: c.danger, border: c.danger },
    skipped: { label: 'Skipped', bg: c.sand, fg: c.textSecondary },
    in_progress: { label: 'Running', bg: c.mark, fg: '#FAF9F5' },
  };
  const s = map[b.status] ?? { label: b.status, bg: c.sand, fg: c.text };
  return (
    <View style={{ borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: s.bg, borderWidth: s.border ? 1 : 0, borderColor: s.border }}>
      <T variant="caption" color={s.fg} style={{ fontFamily: fonts.uiBold }}>
        {s.label}
      </T>
    </View>
  );
}

function Figure({ big, small, danger }: { big: string; small: string; danger?: boolean }) {
  return (
    <View>
      <T tone={danger ? 'danger' : 'text'} style={{ fontFamily: fonts.display, fontSize: 22, lineHeight: 26 }}>
        {big}
      </T>
      <T variant="caption" tone="secondary">
        {small}
      </T>
    </View>
  );
}

/** Whether the pace is enough for the deadline, with the button that helps if it is not. */
function Heading({ goal, view }: { goal: Goal; view: Outlook }) {
  const { c } = useTheme();
  const set = useChange((status: GoalStatus) => api.updateGoal(goal.id, { status }));
  const change = (status: GoalStatus, done: string) =>
    set.mutate(status, { onSuccess: () => showBanner(done), onError: (e) => showBanner(errorMessage(e), 'danger') });
  const help = view.go && {
    session: { label: 'Add a session', press: () => router.push(`/goal/session/${goal.id}`) },
    edit: { label: 'Set a new deadline', press: () => router.push(`/goal/edit/${goal.id}`) },
    finish: { label: 'Mark as finished', press: () => change('done', 'Finished. Well done.') },
    resume: { label: 'Resume goal', press: () => change('active', 'Resumed. Your sessions are booked again.') },
  }[view.go];
  const look = { good: { icon: 'check', color: c.success }, warn: { icon: 'alert', color: c.danger }, plain: { icon: 'clock', color: c.mark } } as const;
  return (
    <Card style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ marginTop: 2 }}>
          <Icon name={look[view.tone].icon} size={20} color={look[view.tone].color} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="label" style={{ fontSize: 16, lineHeight: 22 }}>
            {view.title}
          </T>
          <T variant="bodySm" tone="secondary">
            {view.text}
          </T>
        </View>
      </View>
      {help ? <Button label={help.label} variant="secondary" compact loading={set.isPending} onPress={help.press} /> : null}
    </Card>
  );
}

/** "Notification 7:30 PM, call 7:45 PM": what is set on this phone before it starts. */
function whatRings(ahead: Ring[], tz: string): string {
  const sure = ahead.filter((r) => !r.maybe);
  const note = sure.find((r) => !r.call);
  const call = sure.find((r) => r.call);
  const text = [note && `notification ${clockAt(note.at, tz)}`, call && `call ${clockAt(call.at, tz)}`].filter(Boolean).join(', ');
  return text && text[0].toUpperCase() + text.slice(1);
}

const openItem = (b: Block, tz: string) => router.push({ pathname: '/item/[id]', params: { id: b.id, week: mondayOf(localDate(b.starts_at, tz)) } });

export default function GoalDetail() {
  const goBack = useGoBack();
  const { c } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const state = useLoadedState();
  const now = useNow(60_000);
  const goal = state.goals.find((g) => g.id === id);
  const recent = useQuery({ queryKey: ['recent', id], queryFn: () => api.recentSessions(id, 6), enabled: Boolean(goal) });
  const toggle = useChange(({ mid, done }: { mid: string; done: boolean }) => api.setMilestoneDone(mid, done));

  if (!goal) {
    return (
      <Screen>
        <TopBar />
        <T variant="h2">This goal is gone.</T>
        <Button label="Open my goals" variant="secondary" onPress={() => router.replace('/goals')} />
      </Screen>
    );
  }
  const tz = state.profile.timezone;
  const pct = goalProgress(goal, tz);
  const due = deadlineIn(goal, now, tz);
  const [next, ...later] = goalSessions(state, goal, now);
  const view = outlook(state, goal, now);
  const [y, mo, d] = goal.deadline.split('-').map(Number);
  const startDay = startsLater(goal, localDate(now, tz));
  const currentIdx = goal.milestones.findIndex((m) => !m.done_at);
  const rings = next ? whatRings(ringsAhead(state, now).filter((r) => r.block_id === next.id), tz) : '';
  const active = goal.status === 'active';

  return (
    <Screen>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <IconButton icon="chevronLeft" label="Back" onPress={goBack} />
        <Button label="Edit goal" variant="secondary" compact onPress={() => router.push(`/goal/edit/${goal.id}`)} style={{ borderRadius: 999 }} />
      </View>
      <View style={{ gap: 6 }}>
        <T variant="eyebrow" tone="secondary">
          {`Goal · ${startDay ? `starts ${shortDate(startDay)} · ` : ''}due ${d} ${MONTHS_SHORT[mo - 1]} ${y}`}
        </T>
        <T variant="h1">{goal.title}</T>
        {goal.why ? <T tone="secondary">{goal.why}</T> : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 24 }}>
        <ProgressRing size={116} stroke={14} progress={pct} accessibilityLabel={`${Math.round(pct * 100)} percent done`}>
          <T style={{ fontFamily: fonts.display, fontSize: 28, lineHeight: 32, color: c.text }}>{`${Math.round(pct * 100)}%`}</T>
          <T variant="caption" tone="secondary">
            done
          </T>
        </ProgressRing>
        <View style={{ flex: 1, gap: 12 }}>
          {goal.status === 'done' ? null : <Figure big={due.big} small={due.small} danger={due.late && active} />}
          {goal.milestones.length ? (
            <Figure big={`${milestonesDone(goal)} of ${goal.milestones.length}`} small="milestones done" />
          ) : (
            <Figure big={String(goal.sessions_done)} small={`session${goal.sessions_done === 1 ? '' : 's'} done`} />
          )}
        </View>
      </View>

      <Heading goal={goal} view={view} />

      {next ? (
        <Card tone="ink" padded={false} style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 16 }}>
          <Pressable
            onPress={() => openItem(next, tz)}
            accessibilityRole="button"
            accessibilityLabel={`Next session, ${dayLabel(localDate(next.starts_at, tz))}, ${clockRange(next.starts_at, next.ends_at, tz)}`}
            style={({ pressed }) => ({ flex: 1, padding: 16, gap: 4, opacity: pressed ? 0.75 : 1 })}
          >
            <T variant="eyebrow" color={onInk.accent}>
              {next.status === 'in_progress' ? 'Running now' : 'Next session'}
            </T>
            <T variant="cardTitle" color={onInk.text}>
              {dayLabel(localDate(next.starts_at, tz))}
            </T>
            <T variant="time" color={onInk.text}>
              {clockRange(next.starts_at, next.ends_at, tz)}
            </T>
            {rings ? (
              <T variant="caption" color={onInk.secondary}>
                {rings}
              </T>
            ) : null}
          </Pressable>
          <IconButton icon="play" label="Start this session" tone="kiln" size={48} onPress={() => router.push({ pathname: '/focus/[id]', params: { id: next.id, start: '1' } })} />
        </Card>
      ) : null}

      {active ? (
        <>
          <SectionTitle right={view.go === 'session' || due.late ? null : <Button label="Add a session" variant="link" compact onPress={() => router.push(`/goal/session/${goal.id}`)} />}>
            Coming up
          </SectionTitle>
          {later.length ? (
            <Rows>
              {later.slice(0, 5).map((b) => (
                <Row key={b.id} label={dayLabel(localDate(b.starts_at, tz))} value={clockRange(b.starts_at, b.ends_at, tz)} onPress={() => openItem(b, tz)} />
              ))}
            </Rows>
          ) : (
            <T tone="secondary">{next ? 'Nothing after the next one yet.' : startDay ? `The first session is on ${dayLabel(startDay)} or soon after.` : 'Nothing is booked in the next two weeks.'}</T>
          )}
        </>
      ) : null}

      <SectionTitle>Plan</SectionTitle>
      {goal.milestones.length === 0 ? (
        <T tone="secondary">No milestones yet. Add some from Edit goal.</T>
      ) : (
        <View>
          {goal.milestones.map((m, i) => (
            <Step
              key={m.id}
              m={m}
              last={i === goal.milestones.length - 1}
              state={m.done_at ? 'done' : i === currentIdx ? 'current' : 'next'}
              onToggle={() =>
                toggle.mutate(
                  { mid: m.id, done: !m.done_at },
                  { onError: (e) => showBanner(errorMessage(e), 'danger') },
                )
              }
            />
          ))}
        </View>
      )}

      <SectionTitle>Recent sessions</SectionTitle>
      {goal.sessions_done ? (
        <T tone="secondary">{`${goal.sessions_done} done so far, ${lengthLabel(goal.minutes_done)} in all.`}</T>
      ) : null}
      <Card padded={false}>
        {(recent.data ?? []).length === 0 ? (
          <T tone="secondary" style={{ padding: 16 }}>
            {recent.isLoading ? 'Loading…' : recent.isError ? 'They show up here once there is internet.' : 'Finished and missed sessions show up here.'}
          </T>
        ) : (
          (recent.data ?? []).map((b, i) => {
            const day = localDate(b.starts_at, tz);
            const planned = plannedMinutes(b);
            return (
              <Pressable
                key={b.id}
                onPress={() => openItem(b, tz)}
                accessibilityRole="button"
                accessibilityLabel={`${dayLabel(day)}, ${b.status === 'done' ? `${b.minutes_done ?? planned} of ${planned} minutes` : b.status}`}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, minHeight: 52, borderTopWidth: i ? 1 : 0, borderColor: c.line, gap: 12, opacity: pressed ? 0.7 : 1 })}
              >
                <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono, width: 52 }}>
                  {`${WEEKDAYS_SHORT[weekdayOf(day)]} ${Number(day.slice(8))}`}
                </T>
                <T variant="bodySm" style={{ flex: 1 }}>
                  {b.status === 'done' ? `${b.minutes_done ?? planned} of ${planned} min` : b.status === 'missed' ? 'Not started' : b.note ?? b.status}
                </T>
                <StatusPill b={b} />
              </Pressable>
            );
          })
        )}
      </Card>
    </Screen>
  );
}
