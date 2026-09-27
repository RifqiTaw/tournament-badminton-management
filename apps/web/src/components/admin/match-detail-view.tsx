'use client';

import { scheduleMatchRequestSchema } from '@tournament/contracts';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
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
  const searchParams = useSearchParams();
  const tournamentId = searchParams.get('tournamentId');
  const resource = useAdminResource(async () => { const [match, members, courts] = await Promise.all([adminApi.matches.get(api, matchId), currentCommunityId ? communitiesApi.members.list(api, currentCommunityId) : Promise.resolve({ data: [], meta: { requestId: 'local', pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } } }), tournamentId ? adminApi.courts.list(api, tournamentId) : Promise.resolve({ data: [], meta: { requestId: 'local', pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } } })]); return { match, members: members.data, courts: courts.data }; }, [api, currentCommunityId, matchId, tournamentId]);
  useRealtimeInvalidation({ scope: 'MATCH', id: matchId }, () => { void resource.reload(); }, resource.data?.match.revision);
  const mutation = useAdminMutation();
  const [courtId, setCourtId] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [scorerId, setScorerId] = useState('');
  useEffect(() => { if (resource.data) { setCourtId(resource.data.match.courtId ?? ''); setScheduledAt(resource.data.match.scheduledAt ? resource.data.match.scheduledAt.slice(0, 16) : ''); setScorerId(resource.data.match.assignedScorerId ?? ''); } }, [resource.data]);
  if (resource.loading || !resource.data) return <LoadingState label="Loading match…" />;
  if (resource.error) return <ErrorState description={errorMessage(resource.error)} />;
  const { match, courts, members } = resource.data;

  async function saveSchedule() { const parsed = scheduleMatchRequestSchema.safeParse({ courtId: courtId || null, scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null }); if (!parsed.success) { await mutation.run(() => Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid schedule')), ''); return; } const updated = await mutation.run(() => adminApi.matches.schedule(api, match.id, parsed.data), 'Match schedule saved.'); if (updated) resource.setData({ ...resource.data!, match: updated }); }
  async function assignScorer() { const updated = await mutation.run(() => adminApi.matches.assignScorer(api, match.id, { userId: scorerId || null }), 'Scorer assignment saved.'); if (updated) resource.setData({ ...resource.data!, match: updated }); }

  return <><PageHeading eyebrow="Match management" title={match.roundLabel} description={`Match ${match.id} · revision ${match.revision}`} action={<Badge>{match.status}</Badge>} /><div className="grid gap-6 lg:grid-cols-[1fr_360px]"><div className="space-y-6"><Card><CardHeader><CardTitle>Participants and result</CardTitle><CardDescription>The frontend displays IDs until a richer match projection is introduced; it does not infer participants.</CardDescription></CardHeader><CardContent className="grid gap-3 sm:grid-cols-2"><Stat label="Home team" value={match.homeTeamId ?? 'TBD'} /><Stat label="Away team" value={match.awayTeamId ?? 'TBD'} /><Stat label="Sets" value={`${match.homeSetsWon}–${match.awaySetsWon}`} /><Stat label="Winner" value={match.winnerTeamId ?? 'Not decided'} /></CardContent></Card><Card><CardHeader><CardTitle>Sets</CardTitle></CardHeader><CardContent><Table><TableHeader><TableRow><TableHead>Set</TableHead><TableHead>Score</TableHead><TableHead>Status</TableHead><TableHead>Winner</TableHead></TableRow></TableHeader><TableBody>{match.sets.map((set) => <TableRow key={set.setNumber}><TableCell>{set.setNumber}</TableCell><TableCell>{set.homeScore}–{set.awayScore}</TableCell><TableCell>{set.status}</TableCell><TableCell>{set.winner ?? '—'}</TableCell></TableRow>)}</TableBody></Table></CardContent></Card></div><div className="space-y-6"><Card><CardHeader><CardTitle>Schedule</CardTitle><CardDescription>Court and team concurrency conflicts are returned by the API.</CardDescription></CardHeader><CardContent className="space-y-4"><Field label="Court"><select className={selectClassName} value={courtId} onChange={(event) => setCourtId(event.target.value)}><option value="">Unassigned</option>{courts.map((court) => <option key={court.id} value={court.id}>{court.name} · {court.status}</option>)}</select></Field>{!tournamentId && <p className="text-xs text-amber-700">Open this match from its tournament to select a court.</p>}<Field label="Scheduled time"><Input type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} /></Field><Button className="w-full" disabled={mutation.pending} onClick={() => void saveSchedule()}>Save schedule</Button></CardContent></Card><Card><CardHeader><CardTitle>Scorer assignment</CardTitle></CardHeader><CardContent className="space-y-4"><Field label="Scorer"><select className={selectClassName} value={scorerId} onChange={(event) => setScorerId(event.target.value)}><option value="">Unassigned</option>{members.map((member) => <option key={member.userId} value={member.userId}>{member.fullName} · {member.role}</option>)}</select></Field><Button className="w-full" disabled={mutation.pending} onClick={() => void assignScorer()}>Assign scorer</Button></CardContent></Card><Feedback error={mutation.error} success={mutation.success} /></div></div></>;
}
function Stat({ label, value }: { label: string; value: string }) { return <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 break-all font-semibold">{value}</p></div>; }
