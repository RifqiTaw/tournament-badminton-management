'use client';

import type { InvitationPreview } from '@tournament/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { errorMessage } from '@/components/admin/feedback';
import { FormError } from '@/components/auth/auth-fields';
import { useAuth } from '@/components/auth/auth-provider';
import { CourtLines } from '@/components/public/court-art';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { invitationsApi } from '@/lib/api/invitations';

import { CommunityAvatar } from './community-avatar';
import { communityRoleLabel } from '@/lib/labels';

const statusMessage: Record<InvitationPreview['status'], string> = {
  PENDING: '',
  ACCEPTED: 'Undangan ini sudah diterima.',
  REVOKED: 'Undangan ini sudah dicabut oleh komunitas.',
  EXPIRED: 'Undangan ini sudah kedaluwarsa. Minta pemilik atau admin komunitas mengirim yang baru.',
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

  if (error) return <ErrorState title="Undangan tidak tersedia" description={error} />;
  if (!preview) return <LoadingState label="Memuat undangan…" />;

  const next = `/invitations/${token}`;

  return <Card className="w-full overflow-hidden rounded-3xl"><div className="relative h-24 bg-gradient-to-br from-brand-600 to-brand-900"><CourtLines className="absolute inset-x-6 top-1/2 w-[calc(100%-3rem)] -translate-y-1/2 text-white/20" /></div><CardHeader className="-mt-10"><CommunityAvatar name={preview.communityName} className="size-16 rounded-2xl text-xl ring-4 ring-white" /><p className="mt-3 text-xs font-bold uppercase tracking-[0.16em] text-brand-700">Undangan komunitas</p><CardTitle className="text-2xl font-black">Bergabung ke {preview.communityName}</CardTitle><CardDescription>Anda diundang bergabung sebagai <span className="font-semibold text-slate-700">{communityRoleLabel[preview.role].toLowerCase()}</span>.</CardDescription></CardHeader><CardContent className="space-y-4">
    {preview.status !== 'PENDING' ? <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">{statusMessage[preview.status]}</p> : status === 'anonymous' ? <div className="space-y-3"><p className="text-sm text-slate-600">Masuk atau buat akun dengan <span className="font-semibold text-slate-800">{preview.email}</span> untuk menerima undangan.</p><Button asChild className="h-11 w-full rounded-xl"><Link href={`/login?next=${encodeURIComponent(next)}`}>Masuk</Link></Button><Button asChild className="h-11 w-full rounded-xl" variant="outline"><Link href={`/register?next=${encodeURIComponent(next)}`}>Buat akun</Link></Button></div> : status === 'loading' ? <LoadingState label="Memulihkan sesi…" /> : user && user.email.toLowerCase() !== preview.email.toLowerCase() ? <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">Anda masuk sebagai {user.email}, tetapi undangan ini dikirim ke {preview.email}. Masuk dengan akun tersebut untuk menerimanya.</p> : <Button className="h-11 w-full rounded-xl" disabled={accepting} onClick={() => void accept()}>{accepting ? 'Bergabung…' : 'Terima undangan'}</Button>}
    <FormError message={error} />
  </CardContent></Card>;
}
