import type { MyCommunity, User } from '@tournament/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AuthProvider } from '@/components/auth/auth-provider';
import { ProtectedRoute } from '@/components/auth/protected-route';
import { AdminShell } from '@/components/shells/admin-shell';
import { PublicShell } from '@/components/shells/public-shell';
import { ScorerShell } from '@/components/shells/scorer-shell';

const baseUser: User = {
  id: 'user-1',
  email: 'official@example.com',
  fullName: 'Tournament Official',
  isActive: true,
  lastLoginAt: null,
  createdAt: '2026-09-24T10:00:00.000Z',
  updatedAt: '2026-09-24T10:00:00.000Z',
};

const memberCommunity: MyCommunity = { id: 'community-1', name: 'City Club', slug: 'city-club', createdAt: '2026-09-24T10:00:00.000Z', role: 'MEMBER' };
const ownerCommunity: MyCommunity = { ...memberCommunity, role: 'OWNER' };

describe('route access and responsive shells', () => {
  it('keeps protected content hidden from anonymous visitors', () => {
    render(<AuthProvider initialSession={null}><ProtectedRoute requireCommunityAdmin><p>Secret admin content</p></ProtectedRoute></AuthProvider>);
    expect(screen.getByText('Perlu masuk dulu')).toBeInTheDocument();
    expect(screen.queryByText('Secret admin content')).not.toBeInTheDocument();
  });

  it('rejects an authenticated user with no owner/admin community', () => {
    render(<AuthProvider initialSession={{ accessToken: 'token', user: baseUser, communities: [memberCommunity], assignments: [] }}><ProtectedRoute requireCommunityAdmin><p>Secret admin content</p></ProtectedRoute></AuthProvider>);
    expect(screen.getByText('Belum jadi admin komunitas')).toBeInTheDocument();
  });

  it('renders protected admin content for a community owner', () => {
    render(<AuthProvider initialSession={{ accessToken: 'token', user: baseUser, communities: [ownerCommunity], assignments: [] }}><ProtectedRoute requireCommunityAdmin><p>Secret admin content</p></ProtectedRoute></AuthProvider>);
    expect(screen.getByText('Secret admin content')).toBeInTheDocument();
  });

  it('lets any authenticated user open a route with no community requirement', () => {
    render(<AuthProvider initialSession={{ accessToken: 'token', user: baseUser, communities: [], assignments: [] }}><ProtectedRoute><p>Scorer content</p></ProtectedRoute></AuthProvider>);
    expect(screen.getByText('Scorer content')).toBeInTheDocument();
  });

  it('keeps the public tournament shell accessible without a session', () => {
    render(<PublicShell><p>Published tournaments</p></PublicShell>);
    expect(screen.getByText('Published tournaments')).toBeInTheDocument();
    // Sign-in is open to everyone; organiser authority comes from community membership.
    // Both the header and the footer offer it, and both lead to the same place.
    const signIn = screen.getAllByRole('link', { name: 'Masuk' });
    expect(signIn.length).toBeGreaterThan(0);
    for (const link of signIn) expect(link).toHaveAttribute('href', '/login');
  });

  it('renders the responsive admin and scorer navigation foundations', () => {
    const { unmount } = render(<AuthProvider initialSession={{ accessToken: 'token', user: baseUser, communities: [ownerCommunity], assignments: [] }}><AdminShell><p>Admin body</p></AdminShell></AuthProvider>);
    expect(screen.getByRole('navigation', { name: 'Navigasi admin' })).toBeInTheDocument();
    // On phones the same sidebar opens as a drawer from the menu button.
    fireEvent.click(screen.getByRole('button', { name: 'Buka menu' }));
    expect(screen.getByRole('navigation', { name: 'Navigasi admin (ponsel)' })).toBeInTheDocument();
    unmount();

    render(<AuthProvider initialSession={{ accessToken: 'token', user: baseUser, communities: [], assignments: [] }}><ScorerShell><p>Scorer body</p></ScorerShell></AuthProvider>);
    expect(screen.getAllByRole('link', { name: 'Komunitas' }).every((link) => link.getAttribute('href') === '/communities')).toBe(true);
    expect(screen.getByRole('navigation', { name: 'Navigasi pencatat skor' })).toBeInTheDocument();
    expect(screen.getByText('Scorer body')).toBeInTheDocument();
  });
});
