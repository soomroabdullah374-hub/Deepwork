import { describe, expect, it } from '@jest/globals';
import type { PhoneChecks, RingEntry } from '../../../modules/deepwork-call';
import { callsAnswered, phoneHints, ringStories, ringTrouble, setupSteps, troubleText } from '../setup';

const GOOD: PhoneChecks = {
  notifications: true, reminders_channel: 'ok', calls_channel: 'ok', exact_alarms: true, battery: true, restricted: false,
  full_screen: true, microphone: true, maker: 'other', ringer: 'normal', ring_volume: 0.6, media_volume: 0.5, do_not_disturb: false,
  started_at: 0, armed: 40,
};
const states = (c: Partial<PhoneChecks>, ticked: string[] = []) =>
  Object.fromEntries(setupSteps({ ...GOOD, ...c }, ticked, { urduVoice: null }).map((s) => [s.id, s.state]));

describe('what this phone needs so it can ring', () => {
  it('asks only for what is there to ask on an ordinary phone', () => {
    expect(states({})).toEqual({ notifications: 'ok', microphone: 'ok', battery: 'ok' });
    expect(states({ notifications: false, battery: false })).toEqual({ notifications: 'todo', microphone: 'ok', battery: 'todo' });
  });

  it('adds the switches that were turned off by hand, and only then', () => {
    expect(states({ calls_channel: 'silent', exact_alarms: false, full_screen: false, restricted: true })).toMatchObject({
      calls_channel: 'todo', exact_alarms: 'todo', full_screen: 'todo', app: 'todo',
    });
  });

  it('on a Vivo reads two switches and asks about the two it cannot read', () => {
    expect(states({ maker: 'vivo', popups: false, lock_screen: true })).toEqual({
      notifications: 'ok', microphone: 'ok', battery: 'ok', lock_screen: 'ok', popups: 'todo', autostart: 'ask', background_power: 'ask',
    });
    // a phone that does not tell: all four are up to the person
    expect(states({ maker: 'vivo' })).toMatchObject({ lock_screen: 'ask', popups: 'ask' });
    // ticked off by the person
    expect(states({ maker: 'vivo', popups: true, lock_screen: true }, ['autostart', 'background_power'])).toMatchObject({ autostart: 'ok', background_power: 'ok' });
    // a tick does not hide a switch that is known to be off
    expect(states({ maker: 'vivo', popups: false, lock_screen: true }, ['popups'])).toMatchObject({ popups: 'todo' });
  });

  it('asks for an Urdu voice only when calls are in Urdu and the phone has none', () => {
    const ids = (urduVoice: boolean | null) => setupSteps(GOOD, [], { urduVoice }).map((s) => `${s.id}:${s.state}`);
    expect(ids(null)).not.toContain('voice:todo');
    expect(ids(true)).toContain('voice:ok');
    expect(ids(false)).toContain('voice:todo');
  });

  it('offers updates without a question only where Android knows such a thing, and never insists', () => {
    expect(states({})).not.toHaveProperty('own_updates');
    expect(states({ own_updates: true })).toMatchObject({ own_updates: 'ok' });
    expect(setupSteps({ ...GOOD, own_updates: false }, [], { urduVoice: null }).find((s) => s.id === 'own_updates')).toMatchObject({ state: 'todo', must: false, page: 'own_updates' });
  });

  it('says when the phone would ring without a sound right now', () => {
    expect(phoneHints(GOOD, false)).toEqual([]);
    expect(phoneHints({ ...GOOD, ringer: 'silent' }, false)[0]).toMatchObject({ id: 'silent' });
    expect(phoneHints({ ...GOOD, ringer: 'vibrate' }, false)[0].text).toContain('vibrate');
    expect(phoneHints({ ...GOOD, ringer: 'silent' }, true)).toEqual([]);
    expect(phoneHints({ ...GOOD, ring_volume: 0 }, false)[0]).toMatchObject({ id: 'volume' });
    expect(phoneHints({ ...GOOD, do_not_disturb: true }, false)[0]).toMatchObject({ id: 'do_not_disturb' });
  });
});

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const entry = (id: string, what: RingEntry['what'], min: number, over: Partial<RingEntry> = {}): RingEntry => ({
  id, kind: 'call', mode: 'call', title: 'Cloud labs', due: T0, when: T0 + min * MIN, what, ...over,
});

describe('what happened to your reminders and calls', () => {
  it('tells one story per call, newest first, without the silent syncs', () => {
    const stories = ringStories([
      entry('call:1', 'rang', 0, { note: 'alarm, phone on vibrate, screen off' }),
      entry('call:1', 'answered', 0.2),
      entry('call:1', 'ended', 2),
      entry('sync:1', 'synced', 3, { kind: 'sync', mode: 'silent' }),
      entry('lead:2', 'shown', 30, { due: T0 + 30 * MIN, kind: 'lead', mode: 'notify', title: 'Gym in 30 min', note: 'alarm' }),
    ]);
    expect(stories.map((s) => s.id)).toEqual(['lead:2', 'call:1']);
    expect(stories[1]).toMatchObject({ title: 'Cloud labs', mode: 'call', tone: 'ok', due: T0, events: ['Rang, vibrating only (phone on vibrate)', 'You answered'] });
    expect(stories[0].events).toEqual(['Shown']);
  });

  it('says plainly when the phone was the problem', () => {
    const [late] = ringStories([entry('a', 'shown', 12, { mode: 'notify', note: 'found late, 12 min late' })]);
    expect(late).toMatchObject({ tone: 'warn', events: ['Shown 12 min late'] });
    const [blocked] = ringStories([entry('b', 'blocked', 60)]);
    expect(blocked).toMatchObject({ tone: 'warn', events: ['Your phone had stopped DeepWork'] });
    const [hidden] = ringStories([entry('c', 'hidden', 0, { mode: 'notify', note: 'notifications are off' })]);
    expect(hidden.events).toEqual(['Not shown: notifications are off']);
    const [off] = ringStories([entry('d', 'phone_off', 60)]);
    expect(off).toMatchObject({ tone: 'muted', events: ['The phone was switched off'] });
    const [second] = ringStories([entry('e', 'rang', 0, { note: 'alarm' }), entry('e', 'missed', 1), entry('e#2-6', 'rang', 6, { note: 'alarm' }), entry('e#2-6', 'answered', 6)]);
    expect(second).toMatchObject({ id: 'e', events: ['Rang', 'Not answered', 'Rang again', 'You answered'] });
  });

  it('tells why a call did not come, or came later', () => {
    const stories = ringStories([
      entry('call:a:0', 'not_needed', 0, { note: 'called' }), // the call before it rang: nothing to tell
      entry('call:b:15', 'not_needed', 0, { note: 'answered' }),
      entry('call:c:15', 'together', 0), entry('call:c:15#w-1', 'rang', 2, { note: 'alarm' }), entry('call:c:15#w-1', 'answered', 2),
    ]);
    expect(Object.fromEntries(stories.map((s) => [s.id, s.events]))).toEqual({
      'call:b:15': ['No call needed: you had seen the notification'],
      'call:c:15': ['Waited for another call to end', 'Rang', 'You answered'],
    });
  });

  it('counts the calls that were answered, a second ring being the same call', () => {
    expect(callsAnswered([entry('lead:1', 'shown', 0, { mode: 'notify' })])).toBeNull();
    expect(callsAnswered([
      entry('a', 'rang', 0), entry('a', 'missed', 1), entry('a#2-6', 'rang', 6), entry('a#2-6', 'answered', 6),
      entry('b', 'rang', 30, { due: T0 + 30 * MIN }), entry('b', 'declined', 30, { due: T0 + 30 * MIN }),
      entry('test-1', 'rang', 40, { kind: 'test' }), entry('c', 'not_needed', 50),
    ])).toEqual({ calls: 2, answered: 1, since: T0 });
  });

  it('counts recent trouble with this phone, for the card on Today', () => {
    const now = T0 + 24 * 60 * MIN;
    expect(ringTrouble([entry('a', 'rang', 0)], now)).toBeNull();
    expect(ringTrouble([entry('a', 'blocked', 5), entry('b', 'blocked', 6), entry('b', 'late', 6)], now)).toEqual({ kind: 'stopped', times: 2 });
    expect(ringTrouble([entry('a', 'hidden', 5)], now)).toEqual({ kind: 'hidden', times: 1 });
    // old news
    expect(ringTrouble([entry('a', 'blocked', 5)], now + 5 * 24 * 60 * MIN)).toBeNull();
  });

  it('notices when the phone keeps the call screen off the lock screen, until a call opens it', () => {
    const now = T0 + 24 * 60 * MIN;
    const dark = { note: 'alarm, screen off' };
    const kept = [entry('a', 'rang', 0, dark), entry('a', 'no_screen', 0.05), entry('a', 'missed', 1)];
    expect(ringTrouble(kept, now)).toEqual({ kind: 'no_screen', times: 1 });
    expect(ringStories(kept)[0]).toMatchObject({ tone: 'warn', events: ['Rang', 'Your phone kept the call screen back', 'Not answered'] });
    // a call while the phone was in use says nothing about it
    expect(ringTrouble([...kept, entry('b', 'rang', 10, { note: 'alarm, phone in use' })], now)).toEqual({ kind: 'no_screen', times: 1 });
    expect(ringTrouble([...kept, entry('test-1', 'rang', 20, dark), entry('test-1', 'answered', 20.1)], now)).toBeNull();
  });

  it('has words for every kind of trouble', () => {
    expect(troubleText({ kind: 'stopped', times: 1 }).short).toBe('Your phone held back a notification');
    expect(troubleText({ kind: 'stopped', times: 3 }).text).toBe('Your phone held DeepWork back 3 times in the last three days.');
    expect(troubleText({ kind: 'hidden', times: 2 }).short).toBe('2 notifications could not be shown');
    expect(troubleText({ kind: 'no_screen', times: 1 }).how).toContain('Display on lock screen');
  });
});
