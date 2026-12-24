import { describe, expect, it } from '@jest/globals';
import { addDays, dayLabel, lengthUntil, localDate, localTime, localToUtc, mondayOf, relativeIn, zoneLabel } from '../time';
import { TZ } from './fixtures';

describe('time zones', () => {
  it('converts local wall time to UTC and back', () => {
    const d = localToUtc('2026-10-26T19:00', 'Asia/Karachi');
    expect(d.toISOString()).toBe('2026-10-26T14:00:00.000Z');
    expect(localDate(d, 'Asia/Karachi')).toBe('2026-10-26');
    expect(localTime(d, 'Asia/Karachi')).toBe('19:00');
  });

  it('handles DST in other zones', () => {
    expect(localToUtc('2026-03-09T09:00', 'America/New_York').toISOString()).toBe('2026-03-09T13:00:00.000Z');
  });

  it('formats days and relative times', () => {
    expect(dayLabel('2026-10-26')).toBe('Mon 26 Oct');
    expect(mondayOf('2026-10-25')).toBe('2026-10-19');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    const now = new Date('2026-10-25T12:15:00Z');
    expect(relativeIn(now, new Date('2026-10-25T13:00:00Z'), TZ)).toBe('in 45 min');
    expect(relativeIn(now, new Date('2026-10-25T14:20:00Z'), TZ)).toBe('in 2 h 5 min');
    expect(relativeIn(now, new Date('2026-10-25T20:05:00Z'), TZ)).toBe('in 8 h');
    expect(relativeIn(now, new Date('2026-10-26T12:20:00Z'), TZ)).toBe('tomorrow');
    // in the middle of the night Friday evening is 43 hours away, and still tomorrow
    const night = localToUtc('2026-12-24T01:38', TZ);
    expect(relativeIn(night, localToUtc('2026-12-25T21:00', TZ), TZ)).toBe('tomorrow');
    expect(relativeIn(night, localToUtc('2026-12-26T07:00', TZ), TZ)).toBe('in 2 days');
    expect(relativeIn(localToUtc('2026-12-24T22:00', TZ), localToUtc('2026-12-28T06:00', TZ), TZ)).toBe('in 4 days');
    expect(zoneLabel('Asia/Karachi')).toContain('UTC+5');
  });
});

describe('lengthUntil', () => {
  it.each([
    ['20:00', '21:30', 90],
    ['23:00', '01:00', 120],
    ['09:00', '09:00', 24 * 60],
    ['00:00', '23:55', 23 * 60 + 55],
  ])('%s to %s is %i minutes', (start, end, minutes) => {
    expect(lengthUntil(start, end)).toBe(minutes);
  });
});
