// The charts of Insights: columns to compare hours, and bars with a name for lists. Tapping a
// column says its numbers in the line above the chart; a screen reader reads each one.

import { type ReactNode, useState } from 'react';
import { type LayoutChangeEvent, Pressable, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg, { Line } from 'react-native-svg';
import { useDraw } from '@/lib/motion';
import { fonts, useTheme } from '@/lib/theme';
import { Card, ProgressBar, T } from '@/ui';

const HEIGHT = 96;
const AXIS = 30;

export interface Column {
  key: string;
  /** Under it; leave out to save room. */
  label?: string;
  /** A second line under it. */
  note?: string;
  value: number;
  /** Drawn behind it. */
  planned?: number;
  /** On top of it, as an empty column. */
  missed?: number;
  /** What it says when tapped, and to a screen reader. */
  says: string;
  now?: boolean;
}

function Bar({ column, top, faded }: { column: Column; top: number; faded: boolean }) {
  const { c } = useTheme();
  const drawn = useDraw(500);
  const tall = (value: number) => Math.min(1, value / top) * HEIGHT;
  // Worklets run on the UI thread and can't call `tall`: hand them the number instead.
  const full = tall(column.value);
  const grow = useAnimatedStyle(() => ({ height: full * drawn.value }));
  const round = { borderTopLeftRadius: 4, borderTopRightRadius: 4 };
  return (
    <View style={{ width: '70%', maxWidth: 22, height: HEIGHT, justifyContent: 'flex-end', opacity: faded ? 0.4 : 1 }}>
      {column.planned ? <View style={{ position: 'absolute', bottom: 0, width: '100%', height: tall(column.planned), backgroundColor: c.sand, ...round }} /> : null}
      {column.missed ? (
        <View
          style={{
            position: 'absolute',
            bottom: full,
            width: '100%',
            height: Math.max(tall(column.missed), 4),
            borderRadius: 4,
            borderWidth: 1.5,
            borderStyle: 'dashed',
            borderColor: c.danger,
          }}
        />
      ) : null}
      <Animated.View style={[{ width: '100%', backgroundColor: c.mark, ...round }, grow]} />
    </View>
  );
}

/** Columns over a baseline. `ticks` are the labels of the axis from the top down to the baseline. */
export function Columns({
  columns,
  top,
  ticks,
  picked,
  onPick,
  line,
}: {
  columns: Column[];
  top: number;
  ticks: string[];
  picked: string | null;
  onPick: (key: string | null) => void;
  /** A value to reach, as a dashed line. */
  line?: number;
}) {
  const { c } = useTheme();
  const [width, setWidth] = useState(0);
  const small = { fontFamily: fonts.mono, fontSize: 10, lineHeight: 13 };
  const labels = columns.some((x) => x.label);
  const notes = columns.some((x) => x.note);
  return (
    <View>
      <View style={{ flexDirection: 'row' }}>
        <View style={{ width: AXIS, height: HEIGHT, justifyContent: 'space-between' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {ticks.map((t, i) => (
            <T key={i} variant="caption" tone="secondary" style={small}>
              {t}
            </T>
          ))}
        </View>
        <View
          style={{ flex: 1, flexDirection: 'row', borderBottomWidth: 1, borderColor: c.lineStrong }}
          onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
        >
          {columns.map((x) => (
            <Pressable
              key={x.key}
              onPress={() => onPick(picked === x.key ? null : x.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: picked === x.key }}
              accessibilityLabel={x.says}
              hitSlop={{ top: 8, bottom: 24 }}
              style={{ flex: 1, alignItems: 'center' }}
            >
              <Bar column={x} top={top} faded={picked !== null && picked !== x.key} />
            </Pressable>
          ))}
          {line && width ? (
            <Svg width={width} height={HEIGHT} style={{ position: 'absolute' }} pointerEvents="none">
              <Line x1={0} x2={width} y1={HEIGHT * (1 - line / top)} y2={HEIGHT * (1 - line / top)} stroke={c.textSecondary} strokeWidth={1.5} strokeDasharray="6 4" />
            </Svg>
          ) : null}
        </View>
      </View>
      {labels ? (
        <View style={{ flexDirection: 'row', marginLeft: AXIS, marginTop: 6 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {columns.map((x) => (
            <View key={x.key} style={{ flex: 1, alignItems: 'center' }}>
              {/* wider than its column when it has to be: its neighbours are empty then */}
              <T variant="caption" tone={x.now ? 'text' : 'secondary'} numberOfLines={1} align="center" style={[small, { width: 44, fontSize: 11 }, x.now ? { fontFamily: fonts.monoMedium } : null]}>
                {x.label ?? ''}
              </T>
              {notes ? (
                <T variant="caption" tone="secondary" numberOfLines={1} align="center" style={[small, { width: 44 }]}>
                  {x.note ?? ''}
                </T>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** What the colours of a chart stand for. */
export function Legend({ items }: { items: ('done' | 'planned' | 'missed' | { target: string })[] }) {
  const { c } = useTheme();
  const box = { width: 10, height: 10, borderRadius: 2 };
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6 }}>
      {items.map((item) => {
        const name = typeof item === 'string' ? { done: 'Done', planned: 'Planned', missed: 'Missed' }[item] : item.target;
        return (
          <View key={name} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {item === 'done' ? <View style={[box, { backgroundColor: c.mark }]} /> : null}
            {item === 'planned' ? <View style={[box, { backgroundColor: c.sand, borderWidth: 1, borderColor: c.lineStrong }]} /> : null}
            {item === 'missed' ? <View style={[box, { borderWidth: 1.5, borderStyle: 'dashed', borderColor: c.danger }]} /> : null}
            {typeof item === 'object' ? (
              <Svg width={18} height={2}>
                <Line x1={0} x2={18} y1={1} y2={1} stroke={c.textSecondary} strokeWidth={1.5} strokeDasharray="6 4" />
              </Svg>
            ) : null}
            <T variant="caption" tone="secondary">
              {name}
            </T>
          </View>
        );
      })}
    </View>
  );
}

/** A card with a title and one line that says the most important thing. */
export function ChartCard({ title, line, children }: { title: string; line?: string | null; children: ReactNode }) {
  return (
    <Card style={{ gap: 14 }}>
      <View style={{ gap: 2 }}>
        <T variant="h2">{title}</T>
        {line ? (
          <T variant="bodySm" tone="secondary" accessibilityLiveRegion="polite">
            {line}
          </T>
        ) : null}
      </View>
      {children}
    </Card>
  );
}

/** A name, a figure, and a bar as long as its share. `tall`: a long name gets a line of its own. */
export function NamedBar({ name, figure, share, quiet, tall }: { name: string; figure: string; share: number; quiet?: boolean; tall?: boolean }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 6 }} accessible accessibilityLabel={`${name}, ${figure}`}>
      <View style={tall ? null : { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
        <T variant="bodySm" style={tall ? null : { flex: 1 }} numberOfLines={tall ? 2 : 1}>
          {name}
        </T>
        <T variant="caption" tone="secondary">
          {figure}
        </T>
      </View>
      <ProgressBar progress={share} color={quiet ? c.textMuted : undefined} />
    </View>
  );
}
