'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { createInvitationRequestSchema, type CommunityRole, type CreateInvitationRequest } from '@tournament/contracts';
import { Check, Copy, LayoutDashboard } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Feedback, errorMessage } from '@/components/admin/feedback';
import { selectClassName } from '@/components/admin/form-field';
import { useAuth } from '@/components/auth/auth-provider';
import { PageHeading } from '@/components/page-heading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { communitiesApi } from '@/lib/api/communities';
import { communityRoleLabel } from '@/lib/labels';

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

  return <><PageHeading eyebrow="Komunitas" title={community?.name ?? 'Anggota'} description="Anggota dan perannya. Pemilik dan admin bisa mengundang anggota baru dan mengatur peran." action={<Button onClick={goToDashboard}><LayoutDashboard className="size-4" />Ke dasbor</Button>} />
    <div className="space-y-6">
      <Card><CardHeader><CardTitle>Anggota</CardTitle><CardDescription>{resource.data.members.length} anggota</CardDescription></CardHeader><CardContent><Table><TableHeader><TableRow><TableHead>Nama</TableHead><TableHead>Email</TableHead><TableHead>Peran</TableHead>{canManage && <TableHead />}</TableRow></TableHeader><TableBody>{resource.data.members.map((member) => <TableRow key={member.membershipId}><TableCell className="font-semibold">{member.fullName}</TableCell><TableCell className="text-slate-500">{member.email}</TableCell><TableCell>{canManage ? <select className={selectClassName} value={member.role} disabled={mutation.pending} onChange={(event) => void changeRole(member.membershipId, event.target.value as CommunityRole)}>{roleOptions.map((role) => <option key={role} value={role}>{communityRoleLabel[role]}</option>)}</select> : <Badge variant="outline">{communityRoleLabel[member.role]}</Badge>}</TableCell>{canManage && <TableCell><Button size="sm" variant="ghost" disabled={mutation.pending} onClick={() => void removeMember(member.membershipId)}>Keluarkan</Button></TableCell>}</TableRow>)}</TableBody></Table><div className="mt-4"><Feedback error={mutation.error} success={mutation.success} /></div></CardContent></Card>

      {canManage && <Card><CardHeader><CardTitle>Undang anggota</CardTitle><CardDescription>Undangan diterima dengan email yang sama — sistem tidak mengirim email; bagikan sendiri link-nya.</CardDescription></CardHeader><CardContent><InviteForm communityId={communityId} onCreated={(invitation) => { setCreatedInvitation(invitation); void resource.reload(); }} />{createdInvitation && <AcceptanceLink email={createdInvitation.email} token={createdInvitation.token} />}</CardContent></Card>}

      {canManage && <Card><CardHeader><CardTitle>Undangan menunggu</CardTitle></CardHeader><CardContent>{resource.data.invitations.filter((invitation) => invitation.status === 'PENDING').length === 0 ? <EmptyState title="Tidak ada undangan yang menunggu" /> : <Table><TableHeader><TableRow><TableHead>Email</TableHead><TableHead>Peran</TableHead><TableHead>Kedaluwarsa</TableHead><TableHead /></TableRow></TableHeader><TableBody>{resource.data.invitations.filter((invitation) => invitation.status === 'PENDING').map((invitation) => <TableRow key={invitation.id}><TableCell>{invitation.email}</TableCell><TableCell><Badge variant="outline">{communityRoleLabel[invitation.role]}</Badge></TableCell><TableCell className="text-slate-500">{new Date(invitation.expiresAt).toLocaleString('id-ID')}</TableCell><TableCell><Button size="sm" variant="ghost" disabled={mutation.pending} onClick={() => void revokeInvitation(invitation.id)}>Cabut</Button></TableCell></TableRow>)}</TableBody></Table>}</CardContent></Card>}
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

  return <Form {...form}><form className="grid gap-4 sm:grid-cols-[1fr_160px_auto] sm:items-end" onSubmit={form.handleSubmit(onSubmit)}><FormField control={form.control} name="email" render={({ field }) => <FormItem><FormLabel>Email</FormLabel><FormControl><Input type="email" {...field} /></FormControl><FormMessage /></FormItem>} /><FormField control={form.control} name="role" render={({ field }) => <FormItem><FormLabel>Peran</FormLabel><FormControl><select className={selectClassName} {...field}><option value="MEMBER">Anggota</option><option value="ADMIN">Admin</option></select></FormControl><FormMessage /></FormItem>} /><Button disabled={form.formState.isSubmitting} type="submit">{form.formState.isSubmitting ? 'Mengundang…' : 'Buat undangan'}</Button>{error && <p role="alert" className="col-span-full rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}</form></Form>;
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

  return <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3"><p className="text-sm text-emerald-900">Undangan untuk {email} sudah dibuat. Bagikan link sekali pakai ini — link hanya ditampilkan sekali:</p><div className="mt-2 flex items-center gap-2"><Input readOnly value={link} className="bg-white" /><Button type="button" size="sm" variant="outline" onClick={() => void copy()}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? 'Tersalin' : 'Salin'}</Button></div></div>;
}
