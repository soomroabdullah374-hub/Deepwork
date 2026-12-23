// Times the way this phone shows them: 8:00 PM, or 20:00 when it is set to 24 hours.

import { getCalendars } from 'expo-localization';
import { AppState } from 'react-native';
import { clockLabel, localTime, rangeLabel } from './time';

let h24: boolean | null = null;
// it may have been switched in the phone's settings meanwhile
AppState.addEventListener('change', () => {
  h24 = null;
});

export function clock24(): boolean {
  try {
    return (h24 ??= getCalendars()[0]?.uses24hourClock ?? false);
  } catch {
    return false;
  }
}

/** "20:00" or "20:00:00" → "8:00 PM" */
export const clock = (time: string): string => clockLabel(time, clock24());

export const clockAt = (at: Date | string | number, tz: string): string => clock(localTime(at, tz));

/** "8:00–9:30 PM" */
export const clockRange = (from: Date | string | number, to: Date | string | number, tz: string): string =>
  rangeLabel(localTime(from, tz), localTime(to, tz), clock24());

/** The server writes times as 18:00 and 18:00–19:00; on screen they follow this phone's clock. */
export const clockText = (text: string): string =>
  text.replace(/\b((?:[01]\d|2[0-3]):[0-5]\d)(?:–((?:[01]\d|2[0-3]):[0-5]\d))?\b/g, (_, from: string, to?: string) =>
    to ? rangeLabel(from, to, clock24()) : clock(from),
  );

/** An hour on an axis: "20", or "8p" */
export function hourTick(hour: number): string {
  const h = hour % 24;
  if (clock24()) return String(hour).padStart(2, '0');
  return `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
}
