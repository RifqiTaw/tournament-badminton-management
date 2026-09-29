'use client';

import {
  updatePlayerRequestSchema,
  upsertCommunityPlayerProfileRequestSchema,
  type CommunityPlayerPrivateProfile,
  type PlayerDirectoryDetail,
} from '@tournament/contracts';
import { useState, type FormEvent } from 'react';

import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field } from '@/components/admin/form-field';
import { ClubField, PrivateFields, clubSelection, clubText, noClub, type ClubChoice } from '@/components/admin/player-directory';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { adminApi } from '@/lib/api/admin';
import type { ApiClient } from '@/lib/api/client';

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * One player seen from the acting community. Shared identity is editable only when that
 * community stewards the player; the private section always belongs to — and is only
 * visible to — the acting community.
 */
export function PlayerDetailDialog({ api, communityId, communityName, playerId, onOpenChange, onChanged }: {
  api: ApiClient;
  communityId: string;
  communityName: string;
  playerId: string | null;
  onOpenChange: (open: boolean) => void;
  onChanged: (player: PlayerDirectoryDetail) => void;
}) {
  return <Dialog open={playerId !== null} onOpenChange={onOpenChange}><DialogContent className="max-w-2xl">
    {playerId !== null && <PlayerDetailBody key={playerId} api={api} communityId={communityId} communityName={communityName} playerId={playerId} onChanged={onChanged} />}
  </DialogContent></Dialog>;
}

function PlayerDetailBody({ api, communityId, communityName, playerId, onChanged }: { api: ApiClient; communityId: string; communityName: string; playerId: string; onChanged: (player: PlayerDirectoryDetail) => void }) {
  const resource = useAdminResource(async () => {
    const [player, profile] = await Promise.all([adminApi.players.get(api, playerId, communityId), adminApi.players.profile(api, communityId, playerId)]);
    return { player, profile };
  }, [api, communityId, playerId]);

  if (resource.loading && !resource.data) return <LoadingState label="Loading player…" />;
  if (resource.error || !resource.data) return <ErrorState description={errorMessage(resource.error)} />;
  const { player, profile } = resource.data;
  const accept = (updated: PlayerDirectoryDetail) => { resource.setData({ player: updated, profile }); onChanged(updated); };

  return <>
    <DialogHeader><DialogTitle>{player.fullName}</DialogTitle><DialogDescription>Master player {player.isManagedByActingCommunity ? '· managed by this community' : '· managed by another community'}</DialogDescription></DialogHeader>
    <div className="max-h-[70vh] space-y-6 overflow-y-auto px-1">
      <SharedSection api={api} communityId={communityId} player={player} onSaved={accept} />
      <AffiliationSection api={api} communityId={communityId} player={player} onSaved={accept} />
      <PrivateSection api={api} communityId={communityId} communityName={communityName} playerId={playerId} profile={profile} onSaved={(saved) => resource.setData({ player, profile: saved })} />
    </div>
  </>;
}

function SharedSection({ api, communityId, player, onSaved }: { api: ApiClient; communityId: string; player: PlayerDirectoryDetail; onSaved: (player: PlayerDirectoryDetail) => void }) {
  const mutation = useAdminMutation();
  const [form, setForm] = useState({ fullName: player.fullName, displayName: player.displayName ?? '', gradeLabel: player.gradeLabel ?? '', gradeScheme: player.gradeScheme ?? '', city: player.city ?? '', country: player.country ?? '' });
  const editable = player.isManagedByActingCommunity;

  async function save(event: FormEvent) {
    event.preventDefault();
    const parsed = updatePlayerRequestSchema.safeParse({ fullName: form.fullName, displayName: nullable(form.displayName), gradeLabel: nullable(form.gradeLabel), gradeScheme: nullable(form.gradeScheme), city: nullable(form.city), country: nullable(form.country) });
    if (!parsed.success) { await mutation.run(() => Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid player')), ''); return; }
    const updated = await mutation.run(() => adminApi.players.update(api, player.id, communityId, parsed.data), 'Shared information saved.');
    if (updated) onSaved(updated);
  }

  return <section aria-label="Shared player information" className="space-y-3">
    <div className="flex items-center justify-between"><h3 className="text-sm font-bold uppercase tracking-wider text-slate-500">Shared player information</h3>{editable ? <Badge>Managed by this community</Badge> : <Badge variant="outline">Read-only</Badge>}</div>
    {!editable && <p className="text-xs text-slate-500">Another community maintains this player&apos;s shared identity. You can still register the player and keep your own private information.</p>}
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={save}>
      <Field label="Full name"><Input disabled={!editable} value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} /></Field>
      <Field label="Display name"><Input disabled={!editable} value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} /></Field>
      <Field label="Grade"><Input disabled={!editable} value={form.gradeLabel} onChange={(event) => setForm({ ...form, gradeLabel: event.target.value })} /></Field>
      <Field label="Grade scheme"><Input disabled={!editable} value={form.gradeScheme} onChange={(event) => setForm({ ...form, gradeScheme: event.target.value })} /></Field>
      <Field label="City"><Input disabled={!editable} value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} /></Field>
      <Field label="Country"><Input disabled={!editable} value={form.country} onChange={(event) => setForm({ ...form, country: event.target.value })} /></Field>
      {editable && <div className="sm:col-span-2 space-y-2"><Feedback error={mutation.error} success={mutation.success} /><Button disabled={mutation.pending} type="submit">{mutation.pending ? 'Saving…' : 'Save shared information'}</Button></div>}
    </form>
  </section>;
}

function AffiliationSection({ api, communityId, player, onSaved }: { api: ApiClient; communityId: string; player: PlayerDirectoryDetail; onSaved: (player: PlayerDirectoryDetail) => void }) {
  const mutation = useAdminMutation();
  const [choice, setChoice] = useState<ClubChoice>({ ...noClub, mode: 'EXISTING' });
  const editable = player.isManagedByActingCommunity;
  const current = player.affiliations.find((affiliation) => affiliation.isPrimary && affiliation.endedAt === null) ?? null;

  async function changeClub() {
    const selection = clubSelection(choice);
    if (selection === null || selection.kind === 'NONE') { await mutation.run(() => Promise.reject(new Error('Select an existing club or enter a new club name.')), ''); return; }
    const updated = await mutation.run(() => adminApi.players.addAffiliation(api, player.id, communityId, { club: selection, isPrimary: true }), 'Club updated.');
    if (updated) { onSaved(updated); setChoice({ ...noClub, mode: 'EXISTING' }); }
  }

  async function setIndependent() {
    if (current === null) return;
    const updated = await mutation.run(() => adminApi.players.endAffiliation(api, player.id, current.id, communityId), 'Player is now independent.');
    if (updated) onSaved(updated);
  }

  return <section aria-label="Club affiliation" className="space-y-3">
    <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500">Club affiliation</h3>
    <p className="text-sm">Current club: <span className="font-semibold">{clubText(player.club)}</span></p>
    {player.affiliations.length > 0 && <ul className="space-y-1 text-xs text-slate-500">{player.affiliations.map((affiliation) => <li key={affiliation.id}>{affiliation.club.name}{affiliation.isPrimary ? '' : ' (secondary)'} · since {affiliation.startedAt.slice(0, 10)}{affiliation.endedAt ? ` · ended ${affiliation.endedAt.slice(0, 10)}` : ' · current'}</li>)}</ul>}
    {editable && <div className="space-y-2">
      <ClubField api={api} communityId={communityId} value={choice} onChange={setChoice} allowNone={false} />
      <div className="flex flex-wrap gap-2"><Button type="button" disabled={mutation.pending} onClick={() => void changeClub()}>Change club</Button>{current && <Button type="button" variant="outline" disabled={mutation.pending} onClick={() => void setIndependent()}>Set independent</Button>}</div>
      <Feedback error={mutation.error} success={mutation.success} />
    </div>}
  </section>;
}

function PrivateSection({ api, communityId, communityName, playerId, profile, onSaved }: { api: ApiClient; communityId: string; communityName: string; playerId: string; profile: CommunityPlayerPrivateProfile; onSaved: (profile: CommunityPlayerPrivateProfile) => void }) {
  const mutation = useAdminMutation();
  const [form, setForm] = useState({ contactEmail: profile.contactEmail ?? '', contactPhone: profile.contactPhone ?? '', birthDate: profile.birthDate ?? '', gender: profile.gender ?? '', notes: profile.notes ?? '' });

  async function save(event: FormEvent) {
    event.preventDefault();
    const parsed = upsertCommunityPlayerProfileRequestSchema.safeParse({ contactEmail: nullable(form.contactEmail), contactPhone: nullable(form.contactPhone), birthDate: nullable(form.birthDate), gender: nullable(form.gender), notes: nullable(form.notes) });
    if (!parsed.success) { await mutation.run(() => Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid private information')), ''); return; }
    const saved = await mutation.run(() => adminApi.players.saveProfile(api, communityId, playerId, parsed.data), 'Private information saved.');
    if (saved) onSaved(saved);
  }

  return <section aria-label={`Private information for ${communityName}`} className="space-y-3">
    <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500">Private information for {communityName}</h3>
    <p className="text-xs text-slate-500">Only admins of {communityName} can see this. It is never shared with other communities or copied into registrations.</p>
    <form className="space-y-3" onSubmit={save}>
      <PrivateFields value={form} onChange={setForm} />
      <Feedback error={mutation.error} success={mutation.success} />
      <Button disabled={mutation.pending} type="submit" variant="outline">{mutation.pending ? 'Saving…' : 'Save private information'}</Button>
    </form>
  </section>;
}
