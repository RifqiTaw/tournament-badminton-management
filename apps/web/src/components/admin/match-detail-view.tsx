'use client';

import { scheduleMatchRequestSchema } from '@tournament/contracts';
import { useEffect, useState } from 'react';

import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
import { loadMatchLookups } from '@/components/admin/matches-view';
import { useAuth } from '@/components/auth/auth-provider';
import { PageHeading } from '@/components/page-heading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';
import { communitiesApi } from '@/lib/api/communities';

export function MatchDetailView({ matchId }: { matchId: string }) {
  const { api, currentCommunityId } = useAuth();
  const resource = useAdminResource(async () => {
    const match = await adminApi.matches.get(api, matchId);
    // Courts and names come from the match's own category → tournament, so the page
    // works whichever link it was opened from.
    const [members, lookups] = await Promise.all([
      currentCommunityId ? communitiesApi.members.list(api, currentCommunityId).then((page) => page.data) : Promise.resolve([]),
      loadMatchLookups(api, { categoryId: match.categoryId }),
    ]);
    const courts = lookups ? (await adminApi.courts.list(api, lookups.tournamentId)).data : [];
    return { match, members, courts, lookups };
  }, [api, currentCommunityId, matchId]);
  useRealtimeInvalidation({ scope: 'MATCH', id: matchId }, () => { void resource.reload(); }, resource.data?.match.revision);
  const mutation = useAdminMutation();
  const [courtId, setCourtId] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [scorerId, setScorerId] = useState('');
  useEffect(() => { if (resource.data) { setCourtId(resource.data.match.courtId ?? ''); setScheduledAt(resource.data.match.scheduledAt ? toLocalInput(resource.data.match.scheduledAt) : ''); setScorerId(resource.data.match.assignedScorerId ?? ''); } }, [resource.data]);
  if (!resource.data) return resource.error ? <ErrorState description={errorMessage(resource.error)} /> : <LoadingState label="Loading match…" />;
  const { match, courts, members, lookups } = resource.data;
  const team = (id: string | null) => (id === null ? 'To be decided' : lookups?.teams.get(id) ?? 'Unknown team');
  const courtName = match.courtId ? lookups?.courts.get(match.courtId) ?? 'Court' : 'No court';
  const categoryName = lookups?.categories.get(match.categoryId) ?? 'Category';

  async function saveSchedule() { const parsed = scheduleMatchRequestSchema.safeParse({ courtId: courtId || null, scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null }); if (!parsed.success) { await mutation.run(() => Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid schedule')), ''); return; } const updated = await mutation.run(() => adminApi.matches.schedule(api, match.id, parsed.data), 'Match schedule saved.'); if (updated) resource.setData({ ...resource.data!, match: updated }); }
  async function assignScorer() { const updated = await mutation.run(() => adminApi.matches.assignScorer(api, match.id, { userId: scorerId || null }), 'Scorer assignment saved.'); if (updated) resource.setData({ ...resource.data!, match: updated }); }

  return <><PageHeading eyebrow={`${categoryName} · match management`} title={`${team(match.homeTeamId)} vs ${team(match.awayTeamId)}`} description={`${match.roundLabel} · ${match.scheduledAt ? new Date(match.scheduledAt).toLocaleString() : 'not scheduled'} · ${courtName}`} action={<Badge variant={match.status === 'IN_PROGRESS' ? 'destructive' : 'default'}>{match.status === 'IN_PROGRESS' ? 'LIVE' : match.status}</Badge>} /><div className="grid gap-6 lg:grid-cols-[1fr_360px]"><div className="space-y-6"><Card><CardHeader><CardTitle>Participants and result</CardTitle></CardHeader><CardContent className="grid gap-3 sm:grid-cols-2"><Stat label="Home team" value={team(match.homeTeamId)} /><Stat label="Away team" value={team(match.awayTeamId)} /><Stat label="Sets" value={`${match.homeSetsWon}–${match.awaySetsWon}`} /><Stat label="Winner" value={match.winnerTeamId ? team(match.winnerTeamId) : 'Not decided'} /></CardContent></Card><Card><CardHeader><CardTitle>Sets</CardTitle></CardHeader><CardContent>{match.sets.length === 0 ? <p className="text-sm text-slate-500">No sets played yet.</p> : <Table><TableHeader><TableRow><TableHead>Set</TableHead><TableHead>Score</TableHead><TableHead>Status</TableHead><TableHead>Winner</TableHead></TableRow></TableHeader><TableBody>{match.sets.map((set) => <TableRow key={set.setNumber}><TableCell>{set.setNumber}</TableCell><TableCell>{set.homeScore}–{set.awayScore}</TableCell><TableCell>{set.status}</TableCell><TableCell>{set.winner === 'HOME' ? team(match.homeTeamId) : set.winner === 'AWAY' ? team(match.awayTeamId) : '—'}</TableCell></TableRow>)}</TableBody></Table>}</CardContent></Card></div><div className="space-y-6"><Card><CardHeader><CardTitle>Schedule</CardTitle><CardDescription>Court and team clashes are rejected by the server.</CardDescription></CardHeader><CardContent className="space-y-4"><Field label="Court"><select className={selectClassName} value={courtId} onChange={(event) => setCourtId(event.target.value)}><option value="">Unassigned</option>{courts.map((court) => <option key={court.id} value={court.id}>{court.name} · {court.status}</option>)}</select></Field><Field label="Scheduled time"><Input type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} /></Field><Button className="w-full" disabled={mutation.pending} onClick={() => void saveSchedule()}>Save schedule</Button></CardContent></Card><Card><CardHeader><CardTitle>Scorer assignment</CardTitle></CardHeader><CardContent className="space-y-4"><Field label="Scorer"><select className={selectClassName} value={scorerId} onChange={(event) => setScorerId(event.target.value)}><option value="">Unassigned</option>{members.map((member) => <option key={member.userId} value={member.userId}>{member.fullName} · {member.role}</option>)}</select></Field><Button className="w-full" disabled={mutation.pending} onClick={() => void assignScorer()}>Assign scorer</Button></CardContent></Card><Feedback error={mutation.error} success={mutation.success} /></div></div></>;
}

/** `datetime-local` wants local wall time, not the UTC slice of an ISO string. */
function toLocalInput(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function Stat({ label, value }: { label: string; value: string }) { return <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 break-words font-semibold">{value}</p></div>; }
