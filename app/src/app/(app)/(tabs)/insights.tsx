// [14] Insights. One week: what was kept, the hours per day and per goal, and what did not
// happen. Twelve weeks: how they compare, when deep work happens, what gets in the way, and
// one thing to try.

import { router, useIsFocused } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChartCard, Columns, Legend, NamedBar } from '@/features/charts';
import { useRingLog } from '@/features/phone';
import { RATINGS } from '@/features/session-sheets';
import { shownTitle } from '@/lib/agenda';
import { clock, clockAt, clockRange, hourTick } from '@/lib/clock';
import { errorMessage } from '@/lib/http';
import { type Advice, advice, averageSession, axisTop, bestDay, bestHours, byPart, byWeekday, hourBars, hourMark, inTheWay, lateLabel, TREND_WEEKS, weekBars } from '@/lib/insights';
import { aheadOfLastWeek, type DayBar, streakLine, weekStats } from '@/lib/model';
import { useAppState, useLoadedState, useNow, useTrend, useWeek } from '@/lib/queries';
import { callsAnswered } from '@/lib/setup';
import { fonts, screenPadding, useTheme } from '@/lib/theme';
import { addDays, dayLabel, lengthLabel, localDate, minutesToTime, mondayOf, MONTHS_SHORT, shortDate, WEEKDAY_LETTERS, WEEKDAYS_LONG } from '@/lib/time';
import type { AppState, Block } from '@/lib/types';
import { Button, Card, IconButton, onInk, ProgressRing, Row, Rows, Segmented, T, TAB_BAR_SPACE, TopShade } from '@/ui';

/** "19–25 Oct" for the week of a Monday. */
function weekLabel(monday: string): string {
  const sunday = addDays(monday, 6);
  return monday.slice(0, 7) === sunday.slice(0, 7) ? `${Number(monday.slice(8))}–${shortDate(sunday)}` : `${shortDate(monday)} – ${shortDate(sunday)}`;
}

function Hero({ eyebrow, figure, text, rate }: { eyebrow: string; figure: string; text: string; rate: number }) {
  return (
    <Card tone="ink" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 20 }}>
      <View style={{ flex: 1, gap: 6 }}>
        <T variant="eyebrow" color={onInk.accent}>
          {eyebrow}
        </T>
        <T variant="display" color={onInk.text}>
          {figure}
        </T>
        <T variant="bodySm" color={onInk.secondary}>
          {text}
        </T>
      </View>
      <ProgressRing size={92} stroke={12} progress={rate} track="#30302E" color="#D97757" accessibilityLabel={`${Math.round(rate * 100)} percent kept`}>
        <T variant="label" color={onInk.text} style={{ fontSize: 18 }}>{`${Math.round(rate * 100)}%`}</T>
      </ProgressRing>
    </Card>
  );
}

/** Numbers that are not there yet: on their way, or out of reach. */
function Waiting({ error, retry }: { error: unknown; retry: () => void }) {
  const { c } = useTheme();
  if (!error) return <ActivityIndicator color={c.mark} style={{ marginVertical: 48 }} />;
  return (
    <Card style={{ gap: 12, alignItems: 'flex-start' }}>
      <T tone="secondary">{errorMessage(error)}</T>
      <Button label="Try again" variant="secondary" compact onPress={retry} />
    </Card>
  );
}

// ───────────────────────── one week
const DAY_AXIS = (top: number) => [hourMark(top), hourMark(top / 2), '0'];

function sayDay(d: DayBar): string {
  if (!d.plannedMin) return `${dayLabel(d.date)}: nothing planned`;
  return `${dayLabel(d.date)}: ${lengthLabel(d.doneMin)} of ${lengthLabel(d.plannedMin)}${d.missedMin ? `, ${lengthLabel(d.missedMin)} missed` : ''}`;
}

function compared(minutes: number | null): string {
  if (minutes === null) return '';
  if (Math.abs(minutes) < 5) return ' About as much as last week by now.';
  return ` ${lengthLabel(Math.abs(minutes))} ${minutes > 0 ? 'more' : 'less'} than last week by now.`;
}

function Week({ state, now }: { state: AppState; now: Date }) {
  const { profile } = state;
  const tz = profile.timezone;
  const thisMonday = mondayOf(localDate(now, tz));
  const [monday, setMonday] = useState(thisMonday);
  const [day, setDay] = useState<string | null>(null);
  const isThisWeek = monday === thisMonday;
  // this week and last week are kept on the phone; older ones are fetched
  const saved = monday >= addDays(thisMonday, -7);
  const other = useWeek(monday, tz, !saved);
  const blocks: Block[] | undefined = saved ? state.blocks : other.data;
  const go = (days: number) => {
    setMonday(addDays(monday, days));
    setDay(null);
  };

  const switcher = (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <IconButton icon="chevronLeft" label="Previous week" tone="clear" size={40} iconSize={18} onPress={() => go(-7)} />
      <T variant="label">{weekLabel(monday)}</T>
      <IconButton icon="chevronRight" label="Next week" tone="clear" size={40} iconSize={18} onPress={() => !isThisWeek && go(7)} style={{ opacity: isThisWeek ? 0.3 : 1 }} />
    </View>
  );
  if (!blocks) {
    return (
      <>
        {switcher}
        <Waiting error={other.error} retry={() => void other.refetch()} />
      </>
    );
  }

  const w = weekStats(state, blocks, monday, now);
  const streak = isThisWeek ? streakLine(state.streak, tz, now) : null;
  const ahead = isThisWeek ? compared(aheadOfLastWeek(blocks, monday, now, tz)) : '';
  const top = axisTop(Math.max(60, ...w.days.map((d) => Math.max(d.plannedMin, d.doneMin + d.missedMin))));
  const picked = w.days.find((d) => d.date === day);
  const target = profile.weekly_target_min;
  return (
    <>
      {switcher}
      <Hero
        eyebrow={isThisWeek ? 'This week' : weekLabel(monday)}
        figure={w.due ? `${w.shownUp} of ${w.due}` : '—'}
        text={(w.due ? `sessions you showed up for.${streak ? ` ${streak}` : ''}` : isThisWeek ? 'No sessions were due yet this week.' : 'No sessions that week.') + ahead}
        rate={w.rate}
      />

      <ChartCard title="Hours" line={picked ? sayDay(picked) : w.plannedMin ? `${lengthLabel(w.doneMin)} done of ${lengthLabel(w.plannedMin)} planned` : 'Nothing planned.'}>
        <Columns
          columns={w.days.map((d) => ({ key: d.date, label: d.letter, value: d.doneMin, planned: d.plannedMin, missed: d.missedMin, says: sayDay(d), now: d.isToday }))}
          top={top}
          ticks={DAY_AXIS(top)}
          picked={day}
          onPick={setDay}
        />
        <Legend items={['done', 'planned', 'missed']} />
        {target ? <NamedBar name="Weekly target" figure={`${lengthLabel(w.doneMin)} of ${lengthLabel(target)}`} share={w.doneMin / target} /> : null}
      </ChartCard>

      <ChartCard title="By goal" line={w.byGoal.length ? null : 'No sessions this week.'}>
        {w.byGoal.map((g) => (
          <NamedBar
            key={g.goalId ?? 'other'}
            name={profile.hide_titles && g.goalId ? 'Focus goal' : g.title}
            figure={`${lengthLabel(g.doneMin)} of ${lengthLabel(g.plannedMin)}${g.today ? ' · today' : ''}`}
            share={g.doneMin / g.plannedMin}
            tall
          />
        ))}
      </ChartCard>

      {w.lost.length ? (
        <View style={{ gap: 8 }}>
          <T variant="h2">Did not happen</T>
          <Rows>
            {w.lost.map((b) => (
              <Row
                key={b.id}
                label={shownTitle(b, profile)}
                caption={`${dayLabel(localDate(b.starts_at, tz))}, ${clockRange(b.starts_at, b.ends_at, tz)}\n${b.status === 'missed' ? 'Not started' : `Skipped${b.note ? `: ${b.note}` : ''}`}`}
                onPress={() => router.push({ pathname: '/item/[id]', params: saved ? { id: b.id } : { id: b.id, week: monday } })}
              />
            ))}
          </Rows>
        </View>
      ) : null}

      <Button label="See this week in the schedule" variant="secondary" icon="calendar" onPress={() => router.push(isThisWeek ? '/schedule' : { pathname: '/schedule', params: { date: monday } })} />
    </>
  );
}

// ───────────────────────── twelve weeks
function Tiles({ tiles }: { tiles: { value: string; label: string }[] }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
      {tiles.map((t) => (
        <Card key={t.label} style={{ flexGrow: 1, flexBasis: '46%', gap: 2 }}>
          <T style={{ fontFamily: fonts.display, fontSize: 22, lineHeight: 28, color: c.text }}>{t.value}</T>
          <T variant="caption" tone="secondary">
            {t.label}
          </T>
        </Card>
      ))}
    </View>
  );
}

const TRY: Record<Advice['go'], { label: string; to: '/goals' | '/settings' }> = {
  goals: { label: 'Open my goals', to: '/goals' },
  alerts: { label: 'Change when it calls', to: '/settings' },
  target: { label: 'Change my target', to: '/settings' },
};

const keptOf = (k: { done: number; due: number }) => `${k.done} of ${k.due} kept`;

function Trend({ state, now }: { state: AppState; now: Date }) {
  const { profile } = state;
  const tz = profile.timezone;
  const today = localDate(now, tz);
  const trend = useTrend(today, useIsFocused());
  const calls = callsAnswered(useRingLog());
  const [week, setWeek] = useState<string | null>(null);
  const [hour, setHour] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const i = trend.data;
  if (!i) return <Waiting error={trend.error} retry={() => void trend.refetch()} />;

  const { done, missed, skipped, minutes, avg_rating: rating, avg_late_min } = i.sessions;
  const due = done + missed + skipped;
  if (!due) {
    return (
      <Card style={{ gap: 6 }}>
        <T variant="h2">Nothing to compare yet</T>
        <T tone="secondary">After a few sessions you see here when you work best, what gets in the way, and how your weeks compare.</T>
      </Card>
    );
  }

  const target = profile.weekly_target_min;
  const weeks = weekBars(i, today);
  const since = i.by_day[0].day;
  const topWeek = axisTop(Math.max(60, target ?? 0, ...weeks.map((w) => w.minutes)));
  const over = weeks.slice(0, -1).filter((w) => addDays(w.monday, 6) >= since);
  const usual = over.length ? Math.round(over.reduce((sum, w) => sum + w.minutes, 0) / over.length / 5) * 5 : null;
  const sayWeek = (w: (typeof weeks)[number]) => `${weekLabel(w.monday)}: ${w.due ? `${lengthLabel(w.minutes)}, ${keptOf(w)}` : 'no sessions'}`;

  const hours = hourBars(i);
  const topHour = axisTop(Math.max(60, ...hours.map((h) => h.minutes)));
  const every = Math.ceil(hours.length / 8);
  const best = bestHours(i);
  const at = (h: number) => clock(minutesToTime(h * 60));
  const sayHour = (h: (typeof hours)[number]) => `${at(h.hour)}: ${h.due ? `${lengthLabel(h.minutes)}, ${keptOf(h)}` : 'nothing yet'}`;

  const weekdays = byWeekday(i);
  const star = bestDay(i);
  const sayWeekday = (d: (typeof weekdays)[number]) => `${WEEKDAYS_LONG[d.weekday]}s: ${d.due ? `${keptOf(d)}, ${lengthLabel(d.minutes)}` : 'no sessions'}`;

  const most = Math.max(1, ...i.by_goal.map((g) => g.minutes));
  const lost = inTheWay(i);
  const tip = advice(i, target, today);
  const late = lateLabel(avg_late_min);
  const length = averageSession(i);
  const chosen = {
    week: weeks.find((w) => w.monday === week),
    hour: hours.find((h) => String(h.hour) === hour),
    day: weekdays.find((d) => String(d.weekday) === day),
  };

  return (
    <>
      {trend.error ? (
        <T variant="caption" tone="secondary">{`From ${dayLabel(localDate(trend.dataUpdatedAt, tz))}, ${clockAt(trend.dataUpdatedAt, tz)}. ${errorMessage(trend.error)}`}</T>
      ) : null}
      <Hero
        eyebrow={`Since ${shortDate(since)}`}
        figure={minutes >= 600 ? `${Math.round(minutes / 60)} h` : lengthLabel(minutes)}
        text={`of deep work. You kept ${done} of ${due} sessions.`}
        rate={done / due}
      />
      {tip ? (
        <Card style={{ gap: 10, alignItems: 'flex-start' }}>
          <T variant="h2">One thing to try</T>
          <T tone="secondary">{tip.text}</T>
          <Button label={TRY[tip.go].label} variant="secondary" compact onPress={() => router.navigate(TRY[tip.go].to)} />
        </Card>
      ) : null}
      <Tiles
        tiles={[
          ...(i.longest_streak > 1 ? [{ value: `${i.longest_streak} in a row`, label: 'Longest streak' }] : []),
          ...(length ? [{ value: lengthLabel(length), label: 'Usual session' }] : []),
          ...(late ? [{ value: late, label: 'Usual start' }] : []),
          ...(rating ? [{ value: `${rating.toFixed(1)} of 5`, label: `Focus: ${RATINGS[Math.round(rating) - 1].toLowerCase()}` }] : []),
          ...(calls ? [{ value: `${calls.answered} of ${calls.calls}`, label: `Calls answered since ${shortDate(localDate(calls.since, tz))}` }] : []),
        ]}
      />

      <ChartCard
        title="Week by week"
        line={chosen.week ? sayWeek(chosen.week) : usual === null ? `${lengthLabel(weeks.at(-1)!.minutes)} so far this week.` : `${lengthLabel(usual)} in a usual week, ${lengthLabel(weeks.at(-1)!.minutes)} so far this week.`}
      >
        <Columns
          columns={weeks.map((w, n) => ({
            key: w.monday,
            label: n === 0 || w.monday.slice(0, 7) !== weeks[n - 1].monday.slice(0, 7) ? MONTHS_SHORT[Number(w.monday.slice(5, 7)) - 1] : undefined,
            value: w.minutes,
            says: sayWeek(w),
          }))}
          top={topWeek}
          ticks={DAY_AXIS(topWeek)}
          picked={week}
          onPick={setWeek}
          line={target ?? undefined}
        />
        {target ? <Legend items={[{ target: `Your target, ${lengthLabel(target)}` }]} /> : null}
      </ChartCard>

      {best ? (
        <ChartCard
          title="When you work"
          line={chosen.hour ? sayHour(chosen.hour) : best.share >= 0.4 ? `${best.share >= 0.95 ? 'All' : 'Most'} of it starts between ${at(best.from)} and ${at(best.to)}.` : 'Your hours are spread over the day.'}
        >
          <Columns
            columns={hours.map((h, n) => ({ key: String(h.hour), label: n % every === 0 ? hourTick(h.hour) : undefined, value: h.minutes, says: sayHour(h) }))}
            top={topHour}
            ticks={DAY_AXIS(topHour)}
            picked={hour}
            onPick={setHour}
          />
          <View style={{ gap: 12 }}>
            {byPart(i).map((p) => (
              <NamedBar key={p.part} name={p.part} figure={keptOf(p)} share={p.done / p.due} />
            ))}
          </View>
        </ChartCard>
      ) : null}

      <ChartCard title="Days you keep" line={chosen.day ? sayWeekday(chosen.day) : star ? `${WEEKDAYS_LONG[star.weekday]}s go best: ${keptOf(star)}.` : null}>
        <Columns
          columns={weekdays.map((d) => ({
            key: String(d.weekday),
            label: WEEKDAY_LETTERS[d.weekday],
            note: d.due ? `${d.done}/${d.due}` : '–',
            value: d.due ? d.done / d.due : 0,
            says: sayWeekday(d),
          }))}
          top={1}
          ticks={['100%', '50%', '0']}
          picked={day}
          onPick={setDay}
        />
      </ChartCard>

      <ChartCard title="By goal">
        {i.by_goal.map((g) => (
          <NamedBar
            key={g.goal_id ?? 'other'}
            name={g.goal_id ? (profile.hide_titles ? 'Focus goal' : g.title) : 'Other deep work'}
            figure={`${lengthLabel(g.minutes)} · ${keptOf({ done: g.done, due: g.done + g.lost })}`}
            share={g.minutes / most}
            tall
          />
        ))}
      </ChartCard>

      {lost.length ? (
        <ChartCard title="What got in the way">
          {lost.map((r) => (
            <NamedBar key={r.what} name={r.what} figure={r.times === 1 ? 'once' : `${r.times} times`} share={r.times / lost[0].times} quiet />
          ))}
        </ChartCard>
      ) : null}
    </>
  );
}

export default function Insights() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const state = useLoadedState();
  const query = useAppState();
  const now = useNow(60_000);
  const [span, setSpan] = useState<'week' | 'trend'>('week');
  const [refreshing, setRefreshing] = useState(false);
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 16, paddingHorizontal: screenPadding, paddingBottom: TAB_BAR_SPACE + insets.bottom + 16, gap: 16 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={c.mark}
            colors={[c.mark]}
            onRefresh={async () => {
              setRefreshing(true);
              await query.refetch();
              setRefreshing(false);
            }}
          />
        }
      >
        <T variant="h1">Insights</T>
        <Segmented
          value={span}
          onChange={setSpan}
          options={[
            { value: 'week', label: 'Week' },
            { value: 'trend', label: `${TREND_WEEKS} weeks` },
          ]}
        />
        {span === 'week' ? <Week state={state} now={now} /> : <Trend state={state} now={now} />}
      </ScrollView>
      <TopShade />
    </View>
  );
}
