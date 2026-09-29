'use client';

import type { MatchSummary } from '@tournament/contracts';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
import { TournamentPicker } from '@/components/admin/tournament-picker';
import { useAuth } from '@/components/auth/auth-provider';
import { PageHeading } from '@/components/page-heading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ErrorState, LoadingState, EmptyState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';

export function MatchesView() {
  const { api } = useAuth();
  const searchParams = useSearchParams();
  const tournamentId = searchParams.get('tournamentId') ?? undefined;
  const categoryId = searchParams.get('categoryId') ?? undefined;
  const [status, setStatus] = useState('');
  const hasFilter = tournamentId !== undefined || categoryId !== undefined;
  const resource = useAdminResource(() => hasFilter ? adminApi.matches.list(api, { tournamentId, categoryId, status: status || undefined } as Parameters<typeof adminApi.matches.list>[1]).then((result) => result.data) : Promise.resolve([]), [api, tournamentId, categoryId, status, hasFilter]);
  const subscription = categoryId === undefined
    ? tournamentId === undefined ? null : { scope: 'TOURNAMENT' as const, id: tournamentId }
    : { scope: 'CATEGORY' as const, id: categoryId };
  useRealtimeInvalidation(subscription, () => { void resource.reload(); });
  if (!hasFilter) return <><PageHeading eyebrow="Tournament operations" title="Matches" description="Review status, scheduling, court assignment, and scorer ownership. Results remain server-authoritative." /><TournamentPicker description="Choose a tournament to view its matches." linkFor={(id) => `/admin/matches?tournamentId=${id}`} /></>;
  return <><PageHeading eyebrow="Tournament operations" title="Matches" description="Review status, scheduling, court assignment, and scorer ownership. Results remain server-authoritative." /><div className="mb-5 max-w-xs"><Field label="Status filter"><select className={selectClassName} value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option><option value="SCHEDULED">Scheduled</option><option value="READY">Ready</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option></select></Field></div>{resource.loading ? <LoadingState label="Loading matches…" /> : resource.error ? <ErrorState description={errorMessage(resource.error)} /> : resource.data?.length === 0 ? <EmptyState title="No matches found" /> : <MatchTable matches={resource.data ?? []} tournamentId={tournamentId} />}</>;
}

function MatchTable({ matches, tournamentId }: { matches: MatchSummary[]; tournamentId?: string }) { return <Card><CardContent className="pt-6"><Table><TableHeader><TableRow><TableHead>Round</TableHead><TableHead>Participants</TableHead><TableHead>Status</TableHead><TableHead>Schedule</TableHead><TableHead /></TableRow></TableHeader><TableBody>{matches.map((match) => <TableRow key={match.id}><TableCell><p className="font-medium">{match.roundLabel}</p><p className="text-xs text-slate-500">Revision {match.revision}</p></TableCell><TableCell className="font-mono text-xs">{match.homeTeamId ?? 'TBD'}<br />{match.awayTeamId ?? 'TBD'}</TableCell><TableCell><Badge variant="outline">{match.status}</Badge>{match.resultType && <p className="mt-1 text-xs text-slate-500">{match.resultType}</p>}</TableCell><TableCell>{match.scheduledAt ? new Date(match.scheduledAt).toLocaleString() : 'Unscheduled'}<p className="text-xs text-slate-500">Court: {match.courtId ?? '—'}</p></TableCell><TableCell><Button asChild size="sm" variant="outline"><Link href={`/admin/matches/${match.id}${tournamentId ? `?tournamentId=${encodeURIComponent(tournamentId)}` : ''}`}>Manage</Link></Button></TableCell></TableRow>)}</TableBody></Table></CardContent></Card>; }
