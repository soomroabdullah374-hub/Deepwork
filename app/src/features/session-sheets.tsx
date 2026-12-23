// How a session ended: finished (how long, how it went, what got done) or skipped (why).
// Both count at once, also without internet.

import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { api } from '@/lib/api';
import { showBanner } from '@/lib/banner';
import { focusedMinutes } from '@/lib/focus';
import { errorMessage } from '@/lib/http';
import { currentMilestone, goalById } from '@/lib/model';
import { queryClient, STATE_KEY, useLoadedState } from '@/lib/queries';
import { act } from '@/lib/sync';
import { fonts, useTheme } from '@/lib/theme';
import { lengthLabel, minutesBetween } from '@/lib/time';
import type { Block } from '@/lib/types';
import { Button, Chip, Field, Icon, IconButton, Sheet, T } from '@/ui';

export const RATINGS = ['Distracted', 'On and off', 'Okay', 'Focused', 'Fully focused'];
const REASONS = ['Too tired', 'Something came up', 'Travelling', 'Not feeling well', 'Not important now'];

interface SheetProps {
  block: Block;
  visible: boolean;
  onClose: () => void;
  /** It is saved; the message says what. */
  onDone: (message: string) => void;
}

interface FinishProps extends SheetProps {
  title?: string;
  onSkip?: () => void;
  /** Ten more minutes instead. */
  onMore?: () => void;
}

export function FinishSheet({ visible, onClose, ...props }: FinishProps) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      {visible ? <FinishForm {...props} /> : null}
    </Sheet>
  );
}

/** Needs the server; the session itself is already saved. */
async function tickMilestone(id: string) {
  try {
    await api.setMilestoneDone(id, true);
    await queryClient.invalidateQueries({ queryKey: STATE_KEY });
  } catch (err) {
    showBanner(`The session is saved, the step isn't ticked yet: ${errorMessage(err)}`, 'danger', 5000);
  }
}

function FinishForm({ block, title = 'Nice work.', onDone, onSkip, onMore }: Omit<FinishProps, 'visible' | 'onClose'>) {
  const { c } = useTheme();
  const state = useLoadedState();
  const goal = goalById(state, block.goal_id);
  const milestone = goal ? currentMilestone(goal) : null;
  const [minutes, setMinutes] = useState(() => {
    if (block.status === 'in_progress') return String(Math.max(1, focusedMinutes(block)));
    return String(block.minutes_done ?? block.planned_min ?? minutesBetween(block.starts_at, block.ends_at));
  });
  const [rating, setRating] = useState(block.rating);
  const [note, setNote] = useState(block.status === 'skipped' ? '' : (block.note ?? ''));
  const [reached, setReached] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = Math.min(1440, Number(minutes) || 0);
  const step = (by: number) => setMinutes(String(Math.max(0, Math.min(1440, count + by))));

  const save = async () => {
    setBusy(true);
    try {
      await act(block.id, 'finish', { minutes: count, rating, note: note.trim() || null });
    } catch (err) {
      setBusy(false);
      showBanner(errorMessage(err), 'danger');
      return;
    }
    if (reached && milestone) void tickMilestone(milestone.id);
    onDone(count ? `Saved: ${lengthLabel(count)} of deep work.` : 'Saved.');
  };

  return (
    <>
      <T variant="h2">{title}</T>
      <T tone="secondary">How many minutes did you focus?</T>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        <IconButton icon="minus" label="Five minutes less" onPress={() => step(-5)} />
        <TextInput
          value={minutes}
          onChangeText={(t) => setMinutes(t.replace(/\D/g, '').slice(0, 4))}
          keyboardType="number-pad"
          selectTextOnFocus
          accessibilityLabel="Minutes of focus"
          maxFontSizeMultiplier={1.2}
          style={{ fontFamily: fonts.mono, fontSize: 40, minWidth: 120, paddingVertical: 4, textAlign: 'center', color: c.text, borderBottomWidth: 1, borderColor: c.lineStrong }}
        />
        <IconButton icon="plus" label="Five minutes more" onPress={() => step(5)} />
      </View>

      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <T variant="label">How focused were you?</T>
          <T variant="label" tone={rating ? 'mark' : 'secondary'}>
            {rating ? RATINGS[rating - 1] : 'optional'}
          </T>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }} accessibilityRole="radiogroup">
          {RATINGS.map((name, i) => {
            const on = rating === i + 1;
            return (
              <Pressable
                key={name}
                onPress={() => setRating(on ? null : i + 1)}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={name}
                style={{ flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.button : c.sand }}
              >
                <T variant="label" color={on ? c.onButton : c.text}>
                  {i + 1}
                </T>
              </Pressable>
            );
          })}
        </View>
      </View>

      <Field
        label="What did you get done? · optional"
        value={note}
        onChangeText={(t) => setNote(t.slice(0, 280))}
        placeholder="Finished the first draft…"
        multiline
      />
      {milestone && block.status !== 'done' ? (
        <Pressable
          onPress={() => setReached(!reached)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: reached }}
          accessibilityLabel={`Step done: ${milestone.title}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
        >
          <View
            style={{ width: 24, height: 24, borderRadius: 8, borderWidth: reached ? 0 : 2, borderColor: c.lineStrong, backgroundColor: reached ? c.success : 'transparent', alignItems: 'center', justifyContent: 'center' }}
          >
            {reached ? <Icon name="check" size={14} color="#FAF9F5" strokeWidth={2.6} /> : null}
          </View>
          <T variant="bodySm" style={{ flex: 1 }}>
            {state.profile.hide_titles ? 'This step of the goal is done' : `Step done: ${milestone.title}`}
          </T>
        </Pressable>
      ) : null}
      <Button label={count ? `Save · ${lengthLabel(count)}` : 'Save'} loading={busy} onPress={save} />
      {onMore ? <Button label="10 more minutes" icon="plus" variant="secondary" onPress={onMore} /> : null}
      {onSkip ? <Button label="Skip it instead" variant="link" style={{ alignSelf: 'center' }} onPress={onSkip} /> : null}
    </>
  );
}

export function SkipSheet({ visible, onClose, ...props }: SheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      {visible ? <SkipForm {...props} /> : null}
    </Sheet>
  );
}

function SkipForm({ block, onDone }: Pick<SheetProps, 'block' | 'onDone'>) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await act(block.id, 'skip', { reason: reason.trim() });
      onDone('Session skipped.');
    } catch (err) {
      setBusy(false);
      showBanner(errorMessage(err), 'danger');
    }
  };
  return (
    <>
      <T variant="h2">Skip this session?</T>
      <T tone="secondary">No guilt. A reason helps you spot patterns later.</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {REASONS.map((r) => (
          <Chip key={r} label={r} selected={reason === r} onPress={() => setReason(reason === r ? '' : r)} />
        ))}
      </View>
      <Field label="Or in your own words · optional" value={reason} onChangeText={(t) => setReason(t.slice(0, 280))} placeholder="Guests came over…" />
      <Button label="Skip session" loading={busy} onPress={save} />
    </>
  );
}
