'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { createInvitationRequestSchema, type CommunityRole, type CreateInvitationRequest } from '@tournament/contracts';
import { ArrowLeft, Check, Copy, LayoutDashboard, MailCheck, UserMinus, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Feedback, errorMessage } from '@/components/admin/feedback';
import { selectClassName } from '@/components/admin/form-field';
import { useAuth } from '@/components/auth/auth-provider';
import { CourtLines } from '@/components/public/court-art';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { communitiesApi } from '@/lib/api/communities';
import { communityRoleLabel } from '@/lib/labels';

import { CommunityAvatar, initials } from './community-avatar';

const roleOptions: CommunityRole[] = ['OWNER', 'ADMIN', 'MEMBER'];

export function CommunityMembersView({ communityId }: { communityId: string }) {
  const { api, communities, communitiesStatus, currentCommunityId, setCurrentCommunityId } = useAuth();
  const router = useRouter();
  const community = communities.find((item) => item.id === communityId);
  const canManage = community?.role === 'OWNER' || community?.role === 'ADMIN';

  function goToDashboard() {
    if (communityId !== currentCommunityId) setCurrentCommunityId(communityId);
    router.push('/admin');
  }
  const emptyInvitations = { data: [] as Awaited<ReturnType<typeof communitiesApi.invitations.list>>['data'], meta: { requestId: 'local', pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } } };
  const resource = useAdminResource(async () => {
    const [members, invitations] = await Promise.all([communitiesApi.members.list(api, communityId), canManage ? communitiesApi.invitations.list(api, communityId) : Promise.resolve(emptyInvitations)]);
    return { members: members.data, invitations: invitations.data };
  }, [api, communityId, canManage]);
  const mutation = useAdminMutation();
  const [createdInvitation, setCreatedInvitation] = useState<{ email: string; token: string } | null>(null);

  if (communitiesStatus !== 'ready') return <LoadingState label="Memuat komunitas…" />;
  if (resource.loading || !resource.data) return <LoadingState label="Memuat anggota…" />;
  if (resource.error) return <ErrorState description={errorMessage(resource.error)} />;

  async function changeRole(membershipId: string, role: CommunityRole) {
    const result = await mutation.run(() => communitiesApi.members.updateRole(api, communityId, membershipId, { role }), 'Peran anggota diperbarui.');
    if (result) await resource.reload();
  }

  async function removeMember(membershipId: string) {
    const result = await mutation.run(() => communitiesApi.members.remove(api, communityId, membershipId), 'Anggota dikeluarkan.');
    if (result) await resource.reload();
  }

  async function revokeInvitation(invitationId: string) {
    const result = await mutation.run(() => communitiesApi.invitations.revoke(api, communityId, invitationId), 'Undangan dicabut.');
    if (result) await resource.reload();
  }

  const pendingInvitations = resource.data.invitations.filter((invitation) => invitation.status === 'PENDING');
  const name = community?.name ?? 'Anggota';

  return <>
    <Link href="/communities" className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-brand-700"><ArrowLeft className="size-4" />Semua komunitas</Link>
    <section className="relative mb-8 overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-brand-950 to-brand-900 text-white shadow-xl shadow-brand-950/20">
      <CourtLines className="pointer-events-none absolute -right-24 -bottom-20 w-[34rem] rotate-[-8deg] text-white/[0.07]" />
      <div className="relative flex flex-col gap-6 p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
        <div className="flex items-center gap-4">
          <CommunityAvatar name={name} className="size-16 rounded-2xl text-xl ring-4 ring-white/10" />
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-300">Komunitas</p>
            <h1 className="mt-1 text-2xl font-black tracking-tight sm:text-3xl">{name}</h1>
            <p className="mt-1 text-sm text-slate-300">{resource.data.members.length} anggota{community ? <> · Anda sebagai <span className="font-semibold text-white">{communityRoleLabel[community.role].toLowerCase()}</span></> : null}</p>
          </div>
        </div>
        <Button onClick={goToDashboard} className="h-11 rounded-full bg-accent-400 px-5 font-bold text-slate-950 hover:bg-accent-300"><LayoutDashboard className="size-4" />Ke dasbor</Button>
      </div>
    </section>

    <div className={canManage ? 'grid items-start gap-6 lg:grid-cols-[1fr_380px]' : ''}>
      <Card className="rounded-3xl">
        <CardHeader className="flex-row items-center justify-between gap-3 space-y-0">
          <div><CardTitle>Anggota</CardTitle><CardDescription>Anggota dan perannya. Pemilik dan admin bisa mengatur peran.</CardDescription></div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-semibold text-slate-700">{resource.data.members.length}</span>
        </CardHeader>
        <CardContent>
          <Table><TableHeader><TableRow><TableHead>Nama</TableHead><TableHead>Peran</TableHead>{canManage && <TableHead />}</TableRow></TableHeader><TableBody>{resource.data.members.map((member) => <TableRow key={member.membershipId}><TableCell><div className="flex items-center gap-3"><span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-bold text-brand-800">{initials(member.fullName)}</span><div className="min-w-0"><p className="truncate font-semibold text-slate-900">{member.fullName}</p><p className="truncate text-xs text-slate-500">{member.email}</p></div></div></TableCell><TableCell>{canManage ? <select aria-label={`Peran ${member.fullName}`} className={selectClassName} value={member.role} disabled={mutation.pending} onChange={(event) => void changeRole(member.membershipId, event.target.value as CommunityRole)}>{roleOptions.map((role) => <option key={role} value={role}>{communityRoleLabel[role]}</option>)}</select> : <Badge variant="outline">{communityRoleLabel[member.role]}</Badge>}</TableCell>{canManage && <TableCell className="text-right"><Button size="sm" variant="ghost" className="text-red-700 hover:bg-red-50" disabled={mutation.pending} onClick={() => void removeMember(member.membershipId)}><UserMinus className="size-4" />Keluarkan</Button></TableCell>}</TableRow>)}</TableBody></Table>
          <div className="mt-4"><Feedback error={mutation.error} success={mutation.success} /></div>
        </CardContent>
      </Card>

      {canManage && <div className="space-y-6">
        <Card className="rounded-3xl">
          <CardHeader>
            <span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-700"><UserPlus className="size-5" /></span>
            <CardTitle className="mt-2">Undang anggota</CardTitle>
            <CardDescription>Undangan diterima dengan email yang sama — sistem tidak mengirim email; bagikan sendiri link-nya.</CardDescription>
          </CardHeader>
          <CardContent><InviteForm communityId={communityId} onCreated={(invitation) => { setCreatedInvitation(invitation); void resource.reload(); }} />{createdInvitation && <AcceptanceLink email={createdInvitation.email} token={createdInvitation.token} />}</CardContent>
        </Card>

        <Card className="rounded-3xl">
          <CardHeader className="flex-row items-center justify-between gap-3 space-y-0"><CardTitle>Undangan menunggu</CardTitle><span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-semibold text-slate-700">{pendingInvitations.length}</span></CardHeader>
          <CardContent>{pendingInvitations.length === 0 ? <p className="flex items-center gap-2 rounded-xl bg-slate-50 p-4 text-sm text-slate-500"><MailCheck className="size-4" />Tidak ada undangan yang menunggu</p> : <ul className="space-y-2">{pendingInvitations.map((invitation) => <li key={invitation.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"><div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-900">{invitation.email}</p><p className="mt-0.5 text-xs text-slate-500">{communityRoleLabel[invitation.role]} · berlaku s.d. {new Date(invitation.expiresAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}</p></div><Button size="sm" variant="ghost" className="text-red-700 hover:bg-red-50" disabled={mutation.pending} onClick={() => void revokeInvitation(invitation.id)}>Cabut</Button></li>)}</ul>}</CardContent>
        </Card>
      </div>}
    </div>
  </>;
}

function InviteForm({ communityId, onCreated }: { communityId: string; onCreated: (invitation: { email: string; token: string }) => void }) {
  const { api } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<CreateInvitationRequest>({ resolver: zodResolver(createInvitationRequestSchema), defaultValues: { email: '', role: 'MEMBER' } });

  async function onSubmit(values: CreateInvitationRequest) {
    setError(null);
    try {
      const invitation = await communitiesApi.invitations.create(api, communityId, values);
      onCreated({ email: invitation.email, token: invitation.token });
      form.reset({ email: '', role: 'MEMBER' });
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return <Form {...form}><form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)}><FormField control={form.control} name="email" render={({ field }) => <FormItem><FormLabel>Email</FormLabel><FormControl><Input type="email" {...field} /></FormControl><FormMessage /></FormItem>} /><FormField control={form.control} name="role" render={({ field }) => <FormItem><FormLabel>Peran</FormLabel><FormControl><select className={selectClassName} {...field}><option value="MEMBER">Anggota</option><option value="ADMIN">Admin</option></select></FormControl><FormMessage /></FormItem>} /><Button className="w-full rounded-full" disabled={form.formState.isSubmitting} type="submit">{form.formState.isSubmitting ? 'Mengundang…' : 'Buat undangan'}</Button>{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}</form></Form>;
}

function AcceptanceLink({ email, token }: { email: string; token: string }) {
  const [copied, setCopied] = useState(false);
  const link = typeof window === 'undefined' ? '' : `${window.location.origin}/invitations/${token}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be denied — the link is still shown for manual copying.
    }
  }

  return <div className="mt-4 rounded-lg border border-brand-200 bg-brand-50 p-3"><p className="text-sm text-brand-900">Undangan untuk {email} sudah dibuat. Bagikan link sekali pakai ini — link hanya ditampilkan sekali:</p><div className="mt-2 flex items-center gap-2"><Input readOnly value={link} className="bg-white" /><Button type="button" size="sm" variant="outline" onClick={() => void copy()}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? 'Tersalin' : 'Salin'}</Button></div></div>;
}
