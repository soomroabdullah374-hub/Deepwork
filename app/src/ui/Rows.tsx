// Lists of settings and actions: one card, a line between the rows.

import { Children, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { fonts, useTheme } from '@/lib/theme';
import { Card } from './Card';
import { Icon, type IconName } from './Icon';
import { T } from './Text';

/** Rows that are left out (null, false) leave no line behind. */
export function Rows({ children }: { children: ReactNode }) {
  const { c } = useTheme();
  const rows = Children.toArray(children);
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

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <T variant="eyebrow" tone="secondary" style={{ marginLeft: 4 }}>
        {title}
      </T>
      <Rows>{children}</Rows>
    </View>
  );
}

export function Row({
  label,
  caption,
  value,
  icon,
  onPress,
  right,
  below,
  danger,
}: {
  label: string;
  caption?: string;
  value?: string;
  icon?: IconName;
  onPress?: () => void;
  right?: ReactNode;
  /** Under the label, over the full width: choices that need the room. */
  below?: ReactNode;
  danger?: boolean;
}) {
  const { c } = useTheme();
  const body = (
    <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 36 }}>
        {icon ? <Icon name={icon} size={20} color={danger ? c.danger : c.mark} /> : null}
        <View style={{ flex: 1 }}>
          <T variant="body" tone={danger ? 'danger' : 'text'} style={{ fontFamily: fonts.uiMedium }}>
            {label}
          </T>
          {caption ? (
            <T variant="caption" tone="secondary">
              {caption}
            </T>
          ) : null}
        </View>
        {value ? (
          <T variant="bodySm" tone="secondary" style={{ fontFamily: /\d/.test(value) ? fonts.mono : fonts.ui }}>
            {value}
          </T>
        ) : null}
        {right}
        {onPress && !right ? <Icon name="chevronRight" size={18} color={c.textSecondary} /> : null}
      </View>
      {below}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[label, value, caption].filter(Boolean).join(', ')}
      style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}
    >
      {body}
    </Pressable>
  );
}
