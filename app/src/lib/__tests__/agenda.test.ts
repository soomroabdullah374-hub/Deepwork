import { describe, expect, it, jest } from '@jest/globals';
import { dayLines, dayToTell, freeGaps, remindersOn, roomNow } from '../agenda';
import { localTime } from '../time';
import { block, makeState, NOW, reminder, TZ } from './fixtures';

const gaps = (date: string, now: Date | number = NOW, state = makeState(), atLeast?: number) =>
  freeGaps(state, date, now, atLeast).map((g) => `${localTime(g.from, TZ)}–${localTime(g.to, TZ)}${g.last ? ' last' : ''}`);

describe('what is still free on a day', () => {
  it('leaves out what is planned and the quiet hours', () => {
    expect(gaps('2026-10-26')).toEqual(['07:00–14:00', '17:00–20:00', '21:30–23:00 last']);
  });
  it('starts now on the same day', () => {
    expect(gaps('2026-10-25')).toEqual(['17:15–18:00', '19:00–23:00 last']);
    expect(gaps('2026-10-25', new Date('2026-10-25T12:40:00Z'))).toEqual(['19:00–23:00 last']); // 17:40: 20 minutes are no gap
    expect(gaps('2026-10-25', new Date('2026-10-25T18:30:00Z'))).toEqual([]); // 23:30, quiet already
  });
  it('knows quiet hours that begin after midnight', () => {
    const state = makeState();
    state.profile.quiet_start = '01:00:00';
    expect(gaps('2026-10-27', NOW, state)).toEqual(['07:00–01:00 last']);
  });
  it('is not confused by things that overlap the edges', () => {
    const state = makeState({ blocks: [block('early', 'commitment', 'Flight', '2026-10-27T05:00', '2026-10-27T09:00'), block('late', 'commitment', 'Party', '2026-10-27T22:00', '2026-10-28T02:00')] });
    expect(gaps('2026-10-27', NOW, state)).toEqual(['09:00–22:00']);
  });
});

describe('the days the assistant shows', () => {
  it('has every day with what was and is on it', () => {
    const days = dayLines(makeState(), '2026-10-24', '2026-10-26', NOW);
    expect(days.map((d) => [d.date, d.items.map((b) => b.id), d.gaps.length])).toEqual([
      ['2026-10-24', ['s_sat24'], 0],
      ['2026-10-25', ['done1', 's_sun25'], 2],
      ['2026-10-26', ['c_mon26', 's_mon26'], 3],
    ]);
  });
  it('leaves out what was removed', () => {
    const state = makeState();
    state.blocks.find((b) => b.id === 'c_mon26')!.status = 'cancelled';
    expect(dayLines(state, '2026-10-26', '2026-10-26', NOW)[0].items.map((b) => b.id)).toEqual(['s_mon26']);
  });
});

describe('your own reminders on a day', () => {
  const state = makeState({
    blocks: [],
    reminders: [
      reminder('late', 'Medicine', '21:00', { weekdays: [0, 1] }),
      reminder('ammi', 'Call Ammi', '18:45', { on_date: '2026-10-25', weekdays: [] }),
      reminder('gone', 'Water', '09:00'),
      reminder('off', 'Bills', '20:00', { enabled: false }),
      reminder('plan', 'My schedule', '20:00', { about: 'schedule' }),
    ],
  });
  it('come in order, without what is over, switched off, or only tells the plan', () => {
    const on = (date: string, from?: Date) => remindersOn(state, date, from).map((r) => `${localTime(r.at, TZ)} ${r.title}`);
    expect(on('2026-10-25', NOW)).toEqual(['18:45 Call Ammi', '21:00 Medicine']);
    expect(on('2026-10-26')).toEqual(['09:00 Water', '21:00 Medicine']);
    expect(on('2026-10-27')).toEqual(['09:00 Water']);
  });
  it('make a day worth telling, also when the calendar is empty', () => {
    expect(dayToTell(state, new Date('2026-10-25T13:00:00Z'))).toMatchObject({ date: '2026-10-25', today: true, items: [], reminders: [{ title: 'Call Ammi' }, { title: 'Medicine' }] });
    // 21:30: tomorrow
    expect(dayToTell(state, new Date('2026-10-25T16:30:00Z'))).toMatchObject({ date: '2026-10-26', today: false, reminders: [{ title: 'Water' }, { title: 'Medicine' }] });
  });
  it('hide their name when titles are hidden', () => {
    const hidden = { ...state, profile: { ...state.profile, hide_titles: true } };
    expect(remindersOn(hidden, '2026-10-27').map((r) => r.title)).toEqual(['Your reminder']);
  });
});

describe('the time there is right now', () => {
  it('is free until the next thing', () => {
    expect(roomNow(makeState(), NOW)).toMatchObject({ here: null, next: { id: 's_sun25' }, free: 45 });
  });
  it('is taken by what is planned now', () => {
    expect(roomNow(makeState(), new Date('2026-10-25T13:30:00Z'))).toMatchObject({ here: { id: 's_sun25' }, next: { id: 'c_mon26' }, free: 0 });
  });
  it('is the whole day with nothing ahead', () => {
    expect(roomNow(makeState({ blocks: [] }), NOW)).toEqual({ here: null, next: null, free: 1440 });
  });
});

describe('times from the server on this phone', () => {
  const clockText = (h24: boolean) => {
    let read = (s: string) => s;
    jest.isolateModules(() => {
      jest.doMock('expo-localization', () => ({ getCalendars: () => [{ uses24hourClock: h24 }] }));
      read = jest.requireActual<typeof import('../clock')>('../clock').clockText;
    });
    return read;
  };
  it('follows a 12 hour clock', () => {
    const text = clockText(false);
    expect(text('Mon 26 Oct · 18:00–19:00')).toBe('Mon 26 Oct · 6:00–7:00 PM');
    expect(text('Mon and Thu · 11:30–12:15')).toBe('Mon and Thu · 11:30 AM–12:15 PM');
    expect(text('Every day · 08:00')).toBe('Every day · 8:00 AM');
    expect(text('Instead of 07:30. It reads out your day.')).toBe('Instead of 7:30 AM. It reads out your day.');
    expect(text('1 h 30 min · until 23 Jan')).toBe('1 h 30 min · until 23 Jan');
  });
  it('leaves them alone on a 24 hour clock', () => {
    expect(clockText(true)('Mon 26 Oct · 18:00–19:00')).toBe('Mon 26 Oct · 18:00–19:00');
  });
});
