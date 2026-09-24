import type { User } from '@tournament/contracts';
import { render, screen } from '@testing-library/react';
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
  role: 'ADMIN',
  isActive: true,
  lastLoginAt: null,
  createdAt: '2026-09-24T10:00:00.000Z',
  updatedAt: '2026-09-24T10:00:00.000Z',
};

describe('route access and responsive shells', () => {
  it('keeps protected content hidden from anonymous visitors', () => {
    render(<AuthProvider initialSession={null}><ProtectedRoute allowedRoles={['ADMIN']}><p>Secret admin content</p></ProtectedRoute></AuthProvider>);
    expect(screen.getByText('Sign in required')).toBeInTheDocument();
    expect(screen.queryByText('Secret admin content')).not.toBeInTheDocument();
  });

  it('rejects an authenticated role that is not allowed', () => {
    render(<AuthProvider initialSession={{ accessToken: 'token', user: { ...baseUser, role: 'SCORER' } }}><ProtectedRoute allowedRoles={['ADMIN']}><p>Secret admin content</p></ProtectedRoute></AuthProvider>);
    expect(screen.getByText('Access denied')).toBeInTheDocument();
  });

  it('renders protected admin content for an administrator', () => {
    render(<AuthProvider initialSession={{ accessToken: 'token', user: baseUser }}><ProtectedRoute allowedRoles={['ADMIN']}><p>Secret admin content</p></ProtectedRoute></AuthProvider>);
    expect(screen.getByText('Secret admin content')).toBeInTheDocument();
  });

  it('keeps the public tournament shell accessible without a session', () => {
    render(<PublicShell><p>Published tournaments</p></PublicShell>);
    expect(screen.getByText('Published tournaments')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Staff sign in' })).toHaveAttribute('href', '/login');
  });

  it('renders the responsive admin and scorer navigation foundations', () => {
    const { unmount } = render(<AuthProvider initialSession={{ accessToken: 'token', user: baseUser }}><AdminShell><p>Admin body</p></AdminShell></AuthProvider>);
    expect(screen.getByRole('navigation', { name: 'Admin navigation' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Admin mobile navigation' })).toBeInTheDocument();
    unmount();

    render(<AuthProvider initialSession={{ accessToken: 'token', user: { ...baseUser, role: 'SCORER' } }}><ScorerShell><p>Scorer body</p></ScorerShell></AuthProvider>);
    expect(screen.getByRole('navigation', { name: 'Scorer navigation' })).toBeInTheDocument();
    expect(screen.getByText('Scorer body')).toBeInTheDocument();
  });
});
