'use client';

import type { InvitationPreview } from '@tournament/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { errorMessage } from '@/components/admin/feedback';
import { useAuth } from '@/components/auth/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { invitationsApi } from '@/lib/api/invitations';

const statusMessage: Record<InvitationPreview['status'], string> = {
  PENDING: '',
  ACCEPTED: 'This invitation has already been accepted.',
  REVOKED: 'This invitation has been revoked by the community.',
  EXPIRED: 'This invitation has expired. Ask the community owner or admin to send a new one.',
};

export function InvitationAcceptView({ token }: { token: string }) {
  const { api, status, user, setCurrentCommunityId, refreshCommunities } = useAuth();
  const router = useRouter();
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    let active = true;
    void invitationsApi.preview(api, token)
      .then((result) => { if (active) setPreview(result); })
      .catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [api, token]);

  async function accept() {
    setAccepting(true);
    setError(null);
    try {
      const community = await invitationsApi.accept(api, token);
      await refreshCommunities();
      setCurrentCommunityId(community.id);
      router.replace('/communities');
    } catch (cause) {
      setError(errorMessage(cause));
      setAccepting(false);
    }
  }

  if (error) return <ErrorState title="Invitation unavailable" description={error} />;
  if (!preview) return <LoadingState label="Loading invitation…" />;

  const next = `/invitations/${token}`;

  return <Card className="w-full max-w-md"><CardHeader><p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">CourtControl</p><CardTitle>Join {preview.communityName}</CardTitle><CardDescription>You have been invited to join as {preview.role.toLowerCase()}.</CardDescription></CardHeader><CardContent className="space-y-4">
    {preview.status !== 'PENDING' ? <p className="text-sm text-slate-600">{statusMessage[preview.status]}</p> : status === 'anonymous' ? <div className="space-y-3"><p className="text-sm text-slate-600">Sign in or create an account with {preview.email} to accept.</p><Button asChild className="w-full"><Link href={`/login?next=${encodeURIComponent(next)}`}>Sign in</Link></Button><Button asChild className="w-full" variant="outline"><Link href={`/register?next=${encodeURIComponent(next)}`}>Create account</Link></Button></div> : status === 'loading' ? <LoadingState label="Restoring session…" /> : user && user.email.toLowerCase() !== preview.email.toLowerCase() ? <p className="text-sm text-red-700">You are signed in as {user.email}, but this invitation was sent to {preview.email}. Sign in with that account to accept.</p> : <Button className="w-full" disabled={accepting} onClick={() => void accept()}>{accepting ? 'Joining…' : 'Accept invitation'}</Button>}
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
  </CardContent></Card>;
}
