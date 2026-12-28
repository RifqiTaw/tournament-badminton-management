import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { BracketTree, type BracketTreeMatch } from '@/components/public/bracket-tree';
import { CategoryPicker } from '@/components/public/category-picker';
import { TournamentNavigation } from '@/components/public/tournament-navigation';
import { SquadPlayers } from '@/components/public/squad-players';

vi.mock('next/navigation', () => ({
  usePathname: () => '/tournaments/city-open/standings',
  useSearchParams: () => new URLSearchParams('category=category-1'),
}));

const side = (name: string) => ({ name, isKnown: true, seed: null, isWinner: false, score: null, scoreLabel: null });
const match = (id: string, home: string, away: string): BracketTreeMatch => ({ id, href: null, isLive: false, caption: 'Belum dijadwalkan', home: side(home), away: side(away) });

describe('public tournament tabs', () => {
  it('links every section and keeps the chosen category between standings and bracket', () => {
    render(<TournamentNavigation slug="city-open" />);
    expect(screen.getByRole('link', { name: 'Ringkasan' })).toHaveAttribute('href', '/tournaments/city-open/overview');
    expect(screen.getByRole('link', { name: 'Jadwal' })).toHaveAttribute('href', '/tournaments/city-open');
    expect(screen.getByRole('link', { name: 'Klasemen' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Bagan' })).toHaveAttribute('href', '/tournaments/city-open/bracket?category=category-1');
  });

  it('offers a category choice only when there is more than one', () => {
    const categories = [{ id: 'a', name: 'Ganda A' }, { id: 'b', name: 'Ganda B' }];
    const { rerender } = render(<CategoryPicker categories={categories} selectedId="b" basePath="/tournaments/city-open/bracket" />);
    expect(screen.getByRole('link', { name: 'Ganda A' })).toHaveAttribute('href', '/tournaments/city-open/bracket?category=a');
    expect(screen.getByRole('link', { name: 'Ganda B' })).toHaveAttribute('aria-current', 'true');
    rerender(<CategoryPicker categories={categories.slice(0, 1)} selectedId="a" basePath="/tournaments/city-open/bracket" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('starts the bracket at the chosen round', () => {
    render(<BracketTree rounds={[
      { roundNumber: 1, name: 'Semifinal', matches: [match('m1', 'Alpha', 'Bravo'), match('m2', 'Charlie', 'Delta')] },
      { roundNumber: 2, name: 'Final', matches: [match('m3', 'Echo', 'Foxtrot')] },
    ]} />);
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Final' }));
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
    expect(screen.getByText('Echo')).toBeInTheDocument();
  });
});

describe('squad players on a match card', () => {
  it('marks who is on court and counts the players that do not fit', () => {
    const players = Array.from({ length: 8 }, (_, index) => ({ id: `p${index + 1}`, name: `Pemain ${index + 1}` }));
    render(<SquadPlayers players={players} onCourt={['p8']} />);
    expect(screen.getByText('Pemain 8')).toContainElement(screen.getByLabelText('sedang main'));
    expect(screen.queryByText('Pemain 6')).not.toBeInTheDocument();
    expect(screen.getByText('+2 pemain lain')).toBeInTheDocument();
  });
});
