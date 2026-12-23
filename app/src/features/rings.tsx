// What the phone will do, and what it did: reminders and calls as short lists.

import { View } from 'react-native';
import { clockAt } from '@/lib/clock';
import type { Ring } from '@/lib/rings';
import type { RingStory } from '@/lib/setup';
import { fonts, useTheme } from '@/lib/theme';
import { dayLabel, localDate } from '@/lib/time';
import { Icon, T } from '@/ui';

/** "7:30 PM  Reminder", in order. */
export function RingList({ rings, tz, today }: { rings: Ring[]; tz: string; today?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 10 }}>
      {rings.map((r) => {
        const day = localDate(r.at, tz);
        return (
          <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Icon name={r.call ? 'phone' : 'bell'} size={16} color={r.call ? c.mark : c.textSecondary} />
            <T style={{ fontFamily: fonts.mono, fontSize: 14, minWidth: 76 }}>{clockAt(r.at, tz)}</T>
            <T variant="bodySm" tone="secondary" style={{ flex: 1 }}>
              {today && day !== today ? `${dayLabel(day)} · ${r.label}` : r.label}
            </T>
          </View>
        );
      })}
    </View>
  );
}

/** What became of reminders and calls: "Rang", "You answered", "Your phone had stopped DeepWork". */
export function StoryList({ stories, tz, titles }: { stories: RingStory[]; tz: string; titles?: boolean }) {
  const { c } = useTheme();
  const color = { ok: c.success, warn: c.danger, muted: c.textSecondary };
  return (
    <View style={{ gap: 14 }}>
      {stories.map((s) => (
        <View key={s.id} style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ paddingTop: 2 }}>
            <Icon name={s.mode === 'call' ? 'phone' : 'bell'} size={16} color={color[s.tone]} />
          </View>
          <View style={{ flex: 1, gap: 1 }}>
            {titles ? (
              <T variant="label" numberOfLines={1}>
                {s.title}
              </T>
            ) : null}
            <T variant="caption" tone="secondary" style={{ fontFamily: fonts.mono }}>
              {`${dayLabel(localDate(s.due, tz))} · ${clockAt(s.due, tz)}`}
            </T>
            <T variant="bodySm" tone={s.tone === 'warn' ? 'danger' : 'text'}>
              {s.events.join(' · ')}
            </T>
          </View>
        </View>
      ))}
    </View>
  );
}
