import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { alertLine, reminderAlerts, reminderLine, ringsAhead, stillBefore } from '../rings';
import { localTime, localToUtc } from '../time';
import { block, makeState, NOW, reminder, TZ } from './fixtures';

let mockLog: { id: string; what: string }[] = [];
jest.mock('../../../modules/deepwork-call', () => ({ ringHistory: () => mockLog }));
jest.mock('expo-localization', () => ({ getCalendars: () => [{ uses24hourClock: false }] }));
jest.mock('../prefs', () => ({ phonePrefs: () => ({ ringOnSilent: true, callTwice: true }) }));
jest.mock('../focus', () => ({ onBreak: () => null }));

beforeEach(() => {
  mockLog = [];
});

const at = (local: string) => localToUtc(local, TZ);
const lines = (state = makeState(), now = NOW, date = '2026-10-26') =>
  ringsAhead(state, now)
    .filter((r) => localToUtc(`${date}T00:00`, TZ).getTime() <= r.at && r.at < localToUtc(`${date}T23:59`, TZ).getTime())
    .map((r) => `${localTime(r.at, TZ)} ${r.call ? 'call' : 'note'} ${r.label}`);

describe('what the screens say about reminders and calls', () => {
  const gym = makeState({ goals: [], commitments: [], reminders: [], blocks: [block('gym', 'commitment', 'Gym', '2026-10-26T18:00', '2026-10-26T19:00')] });
  gym.profile.daily_call_at = null;
  gym.profile.briefing_at = null;
  gym.profile.evening_at = null;

  it('names the notification, the call and the start', () => {
    expect(lines(gym)).toEqual(['17:30 note Notification', '17:45 call Call', "18:00 note It's time"]);
    const missed = { ...gym, profile: { ...gym.profile, call_mode: 'missed' as const } };
    expect(lines(missed)[1]).toBe('17:45 call Call, if you missed the notification');
  });

  it('shows the call at the start only when it really comes', () => {
    const late = at('2026-10-26T17:50');
    expect(lines(gym, late)).toEqual(['18:00 call Call', "18:00 note It's time"]);
    mockLog = [{ id: `call:gym@${at('2026-10-26T18:00').getTime() / 60_000}:15`, what: 'rang' }];
    expect(lines(gym, late)).toEqual(["18:00 note It's time"]);
  });

  it('tells in one line what the phone still does before it begins', () => {
    const start = at('2026-10-26T18:00').getTime();
    const line = (now: string) => stillBefore(ringsAhead(gym, at(now)), start, TZ);
    expect(line('2026-10-26T12:00')).toBe('Notification 5:30 PM, call 5:45 PM');
    expect(line('2026-10-26T17:35')).toBe('Call 5:45 PM');
    // what comes when it begins is not before it
    expect(line('2026-10-26T17:50')).toBe('');
  });

  it('gives a reminder the same, with its name and time', () => {
    const state = { ...gym, blocks: [], reminders: [reminder('r1', 'Call Ammi', '18:45', { on_date: '2026-10-26', weekdays: [] })] };
    expect(lines(state)).toEqual(['18:15 note Notification', '18:30 call Call', "18:45 note It's time"]);
    expect(ringsAhead(state, NOW)[0]).toMatchObject({ reminder_id: 'r1', title: 'Call Ammi', starts_at: at('2026-10-26T18:45').getTime() });
    const plan = { ...gym, blocks: [], reminders: [reminder('r2', 'My schedule', '08:00', { about: 'schedule', on_date: '2026-10-26', weekdays: [] })] };
    expect(lines(plan)).toEqual(['08:00 call Calls with your schedule']);
    plan.reminders[0].mode = 'notify';
    expect(lines(plan)).toEqual(['08:00 note Sends your schedule']);
  });
});

describe('the line in the forms', () => {
  const on = { notifications_enabled: true, call_mode: 'always' as const };
  it('says it in the order it happens', () => {
    expect(alertLine('20:00', { lead: 30, call: 15 }, on)).toBe('Notification at 7:30 PM, call at 7:45 PM, and “It’s time” at 8:00 PM.');
    expect(alertLine('20:00', { lead: 10, call: 60 }, on)).toBe('Call at 7:00 PM, notification at 7:50 PM, and “It’s time” at 8:00 PM.');
    expect(alertLine('20:00', { lead: 30, call: 0 }, on)).toBe('Notification at 7:30 PM, and “It’s time” at 8:00 PM.');
    expect(alertLine('20:00', { lead: 30, call: 15 }, on, { rings: false })).toBe('Notification at 7:30 PM, and “It’s time” at 8:00 PM.');
    expect(alertLine('20:00', { lead: 0, call: 0 }, on)).toBe('Notification at 8:00 PM, when it starts.');
    expect(alertLine('00:10', { lead: 30, call: 15 }, on)).toBe('Notification at 11:40 PM, call at 11:55 PM, and “It’s time” at 12:10 AM.');
  });
  it('says when the call depends on the notification', () => {
    expect(alertLine('20:00', { lead: 30, call: 15 }, { ...on, call_mode: 'missed' })).toBe('Notification at 7:30 PM, call at 7:45 PM if you missed it, and “It’s time” at 8:00 PM.');
  });
  it('tells the truth about something that starts very soon', () => {
    expect(alertLine('20:00', { lead: 30, call: 15 }, on, { soon: 20 })).toBe('Call at 7:45 PM, and “It’s time” at 8:00 PM.');
    expect(alertLine('20:00', { lead: 30, call: 15 }, on, { soon: 15 })).toBe('Call at 8:00 PM, when it starts.');
    expect(alertLine('20:00', { lead: 30, call: 0 }, on, { soon: 5 })).toBe('Notification at 8:00 PM, when it starts.');
    expect(alertLine('20:00', { lead: 30, call: 15 }, { ...on, notifications_enabled: false })).toBe('Notifications and calls are off in Settings, so nothing comes.');
  });
  it('says the same for a reminder of your own', () => {
    expect(reminderLine('17:00', { lead: 30, call: 15 }, on)).toBe('Notification at 4:30 PM, call at 4:45 PM, and “It’s time” at 5:00 PM.');
    expect(reminderLine('17:00', { lead: 0, call: 0 }, on)).toBe('Call at 5:00 PM.');
    expect(reminderLine('17:00', { lead: 30, call: 0 }, on)).toBe('Notification at 4:30 PM, and a call at 5:00 PM.');
    expect(reminderLine('17:00', { lead: 0, call: null }, on)).toBe('Notification at 5:00 PM.');
    expect(reminderLine('17:00', { lead: 30, call: null }, on)).toBe('Notification at 4:30 PM, and “It’s time” at 5:00 PM.');
    expect(reminderLine('17:00', { lead: 30, call: 15 }, on, 5)).toBe('Call at 5:00 PM.');
  });
  it('and in short in the list', () => {
    const { profile } = makeState();
    const short = (over: Parameters<typeof reminder>[3]) => reminderAlerts(reminder('r', 'x', '17:00', over), profile);
    expect(short({})).toBe('Notification 30 min before, call 15 min before');
    expect(short({ lead_min: 5, call_lead_min: 60 })).toBe('Call 1 h before, notification 5 min before');
    expect(short({ lead_min: 0, call_lead_min: 0 })).toBe('Call at its time');
    expect(short({ mode: 'notify' })).toBe('Notification 30 min before');
    expect(short({ mode: 'notify', lead_min: 0 })).toBe('Notification at its time');
    expect(short({ about: 'schedule' })).toBe('Calls and tells you your schedule');
    expect(short({ about: 'schedule', mode: 'notify' })).toBe('Sends you your schedule');
  });
});
