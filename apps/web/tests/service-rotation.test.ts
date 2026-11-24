import { describe, expect, it } from 'vitest';

import { afterRally, chooseService } from '@/lib/scorer/service';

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
