'use client';

import { createRegistrationRequestSchema, updateTeamRequestSchema, type AdminCategoryDetail, type AdminTeam, type PlayerAdmin, type Registration } from '@tournament/contracts';
import { useState } from 'react';

import { ConfirmAction, ReasonAction } from '@/components/admin/confirm-action';
import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
import { useAuth } from '@/components/auth/auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';
import type { ApiClient } from '@/lib/api/client';

interface RegistrationData { players: PlayerAdmin[]; registrations: Registration[]; teams: AdminTeam[] }

export function RegistrationsTeams({ api, category }: { api: ApiClient; category: AdminCategoryDetail }) {
  const { currentCommunityId } = useAuth();
  const resource = useAdminResource(async (): Promise<RegistrationData> => {
    const [players, registrations, teams] = await Promise.all([currentCommunityId ? adminApi.players.list(api, { communityId: currentCommunityId }) : Promise.resolve({ data: [], meta: { requestId: 'local', pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } } }), adminApi.registrations.list(api, category.id), adminApi.teams.list(api, category.id)]);
    return { players: players.data, registrations: registrations.data, teams: teams.data };
  }, [api, category.id, currentCommunityId]);
  useRealtimeInvalidation({ scope: 'CATEGORY', id: category.id }, () => { void resource.reload(); });
  const mutation = useAdminMutation();
  const [form, setForm] = useState({ playerOneId: '', playerTwoId: '', paymentStatus: 'UNPAID', notes: '' });

  if (resource.loading || !resource.data) return <LoadingState label="Loading registrations and teams…" />;
  if (resource.error) return <ErrorState description={errorMessage(resource.error)} />;
  const data = resource.data;

  async function addRegistration(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createRegistrationRequestSchema.safeParse({ playerOneId: form.playerOneId, playerTwoId: form.playerTwoId || undefined, paymentStatus: form.paymentStatus, notes: form.notes || undefined });
    if (!parsed.success) { await mutation.run(() => Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid registration')), ''); return; }
    const created = await mutation.run(() => adminApi.registrations.create(api, category.id, parsed.data), 'Registration added.');
    if (created) { resource.setData({ ...data, registrations: [...data.registrations, created] }); setForm({ playerOneId: '', playerTwoId: '', paymentStatus: 'UNPAID', notes: '' }); }
  }

  async function registrationAction(registration: Registration, action: 'confirm' | 'waitlist' | 'cancel', reason?: string) {
    const changed = await mutation.run(() => action === 'confirm' ? adminApi.registrations.confirm(api, registration.id) : action === 'waitlist' ? adminApi.registrations.waitlist(api, registration.id) : adminApi.registrations.cancel(api, registration.id), `Registration ${action === 'confirm' ? 'confirmed' : action === 'waitlist' ? 'waitlisted' : 'cancelled'}.`);
    if (changed) await resource.reload();
    void reason;
  }

  async function reject(registration: Registration, reason: string) {
    const changed = await mutation.run(() => adminApi.registrations.reject(api, registration.id, reason), 'Registration rejected.');
    if (changed) await resource.reload();
  }

  return <div className="space-y-6"><Card><CardHeader><CardTitle>Add registration</CardTitle><CardDescription>The API enforces singles/doubles membership and duplicate-player constraints.</CardDescription></CardHeader><CardContent><form className="grid gap-4 lg:grid-cols-[1fr_1fr_160px]" onSubmit={addRegistration}><PlayerSelect label="Player one" players={data.players} value={form.playerOneId} onChange={(playerOneId) => setForm({ ...form, playerOneId })} />{category.discipline === 'DOUBLES' && <PlayerSelect label="Player two" players={data.players.filter((player) => player.id !== form.playerOneId)} value={form.playerTwoId} onChange={(playerTwoId) => setForm({ ...form, playerTwoId })} />}<Field label="Payment"><select className={selectClassName} value={form.paymentStatus} onChange={(event) => setForm({ ...form, paymentStatus: event.target.value })}><option value="UNPAID">Unpaid</option><option value="PAID">Paid</option><option value="WAIVED">Waived</option></select></Field><Field label="Notes"><Textarea className="min-h-20" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></Field><div className="flex items-end"><Button className="w-full" disabled={mutation.pending}>{mutation.pending ? 'Adding…' : 'Add registration'}</Button></div></form><div className="mt-4"><Feedback error={mutation.error} success={mutation.success} /></div></CardContent></Card><Card><CardHeader><CardTitle>Registrations</CardTitle><CardDescription>{data.registrations.length} submitted registration{data.registrations.length === 1 ? '' : 's'}</CardDescription></CardHeader><CardContent>{data.registrations.length === 0 ? <EmptyState title="No registrations" /> : <Table><TableHeader><TableRow><TableHead>Players</TableHead><TableHead>Status</TableHead><TableHead>Payment</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader><TableBody>{data.registrations.map((registration) => <TableRow key={registration.id}><TableCell>{registration.players.map((player) => player.displayName || player.fullName).join(' / ')}</TableCell><TableCell><Badge variant="outline">{registration.status}</Badge></TableCell><TableCell>{registration.paymentStatus}</TableCell><TableCell><div className="flex flex-wrap gap-2">{['PENDING', 'WAITLISTED'].includes(registration.status) && <ConfirmAction label="Confirm" title="Confirm registration?" description="This materialises the team and its members." pending={mutation.pending} onConfirm={() => registrationAction(registration, 'confirm')} />}{registration.status === 'PENDING' && <Button size="sm" variant="outline" disabled={mutation.pending} onClick={() => void registrationAction(registration, 'waitlist')}>Waitlist</Button>}{!['REJECTED', 'CANCELLED', 'CONFIRMED'].includes(registration.status) && <ReasonAction label="Reject" title="Reject registration?" description="The reason is recorded on the registration." variant="destructive" pending={mutation.pending} onConfirm={(reason) => reject(registration, reason)} />}{!['REJECTED', 'CANCELLED'].includes(registration.status) && <ConfirmAction label="Cancel" title="Cancel registration?" description="Confirmed teams can only be cancelled before they have played." variant="destructive" pending={mutation.pending} onConfirm={() => registrationAction(registration, 'cancel')} />}</div></TableCell></TableRow>)}</TableBody></Table>}</CardContent></Card><TeamsTable api={api} teams={data.teams} pending={mutation.pending} onChanged={() => resource.reload()} run={mutation.run} /></div>;
}

function PlayerSelect({ label, players, value, onChange }: { label: string; players: PlayerAdmin[]; value: string; onChange: (value: string) => void }) { return <Field label={label}><select className={selectClassName} value={value} onChange={(event) => onChange(event.target.value)}><option value="">Select player</option>{players.map((player) => <option key={player.id} value={player.id}>{player.fullName}{player.club ? ` · ${player.club}` : ''}</option>)}</select></Field>; }

function TeamsTable({ api, teams, pending, onChanged, run }: { api: ApiClient; teams: AdminTeam[]; pending: boolean; onChanged: () => Promise<unknown>; run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null> }) {
  return <Card><CardHeader><CardTitle>Teams and pairs</CardTitle><CardDescription>Members come from confirmed registrations; team metadata remains editable.</CardDescription></CardHeader><CardContent>{teams.length === 0 ? <EmptyState title="No confirmed teams" description="Confirm a registration to materialise its team." /> : <div className="space-y-3">{teams.map((team) => <TeamRow key={team.id} api={api} team={team} pending={pending} onChanged={onChanged} run={run} />)}</div>}</CardContent></Card>;
}

function TeamRow({ api, team, pending, onChanged, run }: { api: ApiClient; team: AdminTeam; pending: boolean; onChanged: () => Promise<unknown>; run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null> }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ displayName: team.displayName, seed: team.seed?.toString() ?? '', clubName: team.clubName ?? '' });
  async function save() { const parsed = updateTeamRequestSchema.safeParse({ displayName: form.displayName, seed: form.seed ? Number(form.seed) : null, clubName: form.clubName || null }); if (!parsed.success) return; const result = await run(() => adminApi.teams.update(api, team.id, parsed.data), 'Team updated.'); if (result) { setEditing(false); await onChanged(); } }
  async function remove(reason: string, disqualify: boolean) { const result = await run(() => adminApi.teams.withdraw(api, team.id, reason, disqualify), disqualify ? 'Team disqualified.' : 'Team withdrawn.'); if (result) await onChanged(); }
  return <div className="rounded-xl border border-slate-200 p-4"><div className="flex flex-col justify-between gap-3 sm:flex-row"><div><div className="flex items-center gap-2"><p className="font-semibold">{team.displayName}</p><Badge variant={team.status === 'ACTIVE' ? 'default' : 'destructive'}>{team.status}</Badge>{team.seed && <Badge variant="outline">Seed {team.seed}</Badge>}</div><p className="mt-1 text-sm text-slate-500">{team.members.map((member) => `${member.position}. ${member.player.displayName || member.player.fullName}`).join(' · ')}</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => setEditing(!editing)}>Edit</Button>{team.status === 'ACTIVE' && <ReasonAction label="Withdraw" title="Withdraw team?" description="The server determines any affected walkovers." pending={pending} onConfirm={(reason) => remove(reason, false)} />}{team.status === 'ACTIVE' && <ReasonAction label="Disqualify" title="Disqualify team?" description="This consequential action is audited and may affect fixtures." variant="destructive" pending={pending} onConfirm={(reason) => remove(reason, true)} />}</div></div>{editing && <div className="mt-4 grid gap-3 sm:grid-cols-3"><Field label="Display name"><Input value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} /></Field><Field label="Seed"><Input min="1" type="number" value={form.seed} onChange={(event) => setForm({ ...form, seed: event.target.value })} /></Field><Field label="Club"><Input value={form.clubName} onChange={(event) => setForm({ ...form, clubName: event.target.value })} /></Field><Button disabled={pending} onClick={() => void save()}>Save team</Button></div>}</div>;
}
