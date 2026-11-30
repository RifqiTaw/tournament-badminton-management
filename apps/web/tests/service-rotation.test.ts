import { describe, expect, it } from 'vitest';

import type { ServiceState } from '@tournament/contracts';

import { afterRally, chooseService, withoutPoint } from '@/lib/scorer/service';

describe('service rotation', () => {
  it('keeps a singles winner serving and passes service to the receiver', () => {
    const opening = chooseService('HOME', 0, 0, { home: 0, away: 0 });
    const afterHome = afterRally(opening, 'HOME', { home: 1, away: 0 }, { home: false, away: false });
    expect(afterHome).toMatchObject({ side: 'HOME', playerIndex: 0 });
    expect(afterRally(afterHome, 'AWAY', { home: 1, away: 1 }, { home: false, away: false })).toMatchObject({ side: 'AWAY', playerIndex: 0 });
  });

  it('rotates a doubles pair only while its own server wins, then selects the receiver pair by score parity', () => {
    const opening = chooseService('HOME', 0, 0, { home: 0, away: 0 });
    const afterHome = afterRally(opening, 'HOME', { home: 1, away: 0 }, { home: true, away: true });
    expect(afterHome).toMatchObject({ side: 'HOME', playerIndex: 0, homeRight: 1, awayRight: 0 });
    const afterAway = afterRally(afterHome, 'AWAY', { home: 1, away: 1 }, { home: true, away: true });
    expect(afterAway).toMatchObject({ side: 'AWAY', playerIndex: 1, homeRight: 1, awayRight: 0 });
    expect(afterRally(afterAway, 'AWAY', { home: 1, away: 2 }, { home: true, away: true })).toMatchObject({ side: 'AWAY', playerIndex: 1, awayRight: 1 });
  });
});

describe('taking a point back', () => {
  const doubles = { home: true, away: true };
  /** Plays rallies from an opening service; returns who served before each and who serves after. */
  const play = (opening: ServiceState, taps: ('HOME' | 'AWAY')[]) => {
    const before: ServiceState[] = [];
    let state = opening;
    let home = 0;
    let away = 0;
    for (const side of taps) {
      before.push(state);
      if (side === 'HOME') home += 1;
      else away += 1;
      state = afterRally(state, side, { home, away }, doubles);
    }
    return { before, state };
  };
  const opening = chooseService('HOME', 0, 1, { home: 0, away: 0 });
  const rallies: ('HOME' | 'AWAY')[] = ['HOME', 'HOME', 'AWAY', 'HOME', 'AWAY', 'AWAY'];

  it('serves as if a wrongly given point had never been played, wherever it was', () => {
    const { before } = play(opening, rallies);
    for (let index = 0; index < rallies.length; index += 1) {
      const rest = rallies.filter((_, at) => at !== index);
      const replayed = play(opening, rest);
      expect(withoutPoint(rallies, before, index, doubles)).toEqual({ taps: rest, before: replayed.before, serviceState: replayed.state });
    }
  });

  it('undoing the last point simply goes back to who served before it', () => {
    const { before } = play(opening, rallies);
    expect(withoutPoint(rallies, before, rallies.length - 1, doubles)?.serviceState).toEqual(before[rallies.length - 1]);
  });

  it('counts from the score the history began at, when the phone joined mid-game', () => {
    // The phone joined at 13-15 and tapped from there: the replay must use the real score
    // (doubles court positions depend on its parity), not count from 0-0.
    const base = { home: 13, away: 15 };
    const opening = chooseService('HOME', 0, 1, base);
    const taps: ('HOME' | 'AWAY')[] = ['AWAY', 'HOME', 'HOME'];
    const before: ServiceState[] = [];
    let state = opening;
    let home = base.home;
    let away = base.away;
    for (const side of taps) {
      before.push(state);
      if (side === 'HOME') home += 1;
      else away += 1;
      state = afterRally(state, side, { home, away }, doubles);
    }
    // Take the first one back: as if 13-15 had gone straight to HOME, HOME.
    let expected = opening;
    expected = afterRally(expected, 'HOME', { home: 14, away: 15 }, doubles);
    expected = afterRally(expected, 'HOME', { home: 15, away: 15 }, doubles);
    expect(withoutPoint(taps, before, 0, doubles, base)?.serviceState).toEqual(expected);
  });

  it('gives up (keeps the service as it is) when who served then is not known', () => {
    const { before } = play(opening, rallies);
    expect(withoutPoint(rallies, before.slice(1), 2, doubles)).toBeNull();
    expect(withoutPoint(rallies, [null, ...before.slice(1)], 0, doubles)).toBeNull();
    expect(withoutPoint(rallies, before, -1, doubles)).toBeNull();
  });
});
