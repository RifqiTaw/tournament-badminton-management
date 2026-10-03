import type { User } from '@tournament/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '@/components/auth/auth-provider';

const user: User = { id: 'user-1', email: 'owner@example.com', fullName: 'Owner', isActive: true, lastLoginAt: null, createdAt: '2026-09-24T10:00:00.000Z', updatedAt: '2026-09-24T10:00:00.000Z' };

const auth = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('@/lib/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/auth')>()),
  refresh: auth.refresh,
  getCurrentUser: vi.fn().mockResolvedValue({ user: { id: 'user-1' }, communities: [], assignments: [] }),
}));

function SessionStatus() {
  const { status } = useAuth();
  return <p>status: {status}</p>;
}

describe('session restore on page load', () => {
  it('sends one refresh even when StrictMode runs the restore effect twice, and stays signed in', async () => {
    // Refresh tokens are single-use: a second request with the same cookie would 401.
    let calls = 0;
    auth.refresh.mockImplementation(() => {
      calls += 1;
      return calls === 1
        ? new Promise((resolve) => setTimeout(() => resolve({ accessToken: 'access', expiresIn: 900, user }), 10))
        : Promise.reject(new Error('refresh token already used'));
    });
    render(<StrictMode><AuthProvider><SessionStatus /></AuthProvider></StrictMode>);
    await waitFor(() => expect(screen.getByText('status: authenticated')).toBeInTheDocument());
    expect(auth.refresh).toHaveBeenCalledTimes(1);
  });
});
