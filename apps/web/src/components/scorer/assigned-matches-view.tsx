'use client';

import type { MatchStatus } from '@tournament/contracts';
import { CalendarClock, MapPin, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { errorMessage } from '@/components/admin/feedback';
import { useAuth } from '@/components/auth/auth-provider';
import { PageHeading } from '@/components/page-heading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { scorerApi } from '@/lib/api/scorer';

const filters: Array<{ label: string; value: '' | MatchStatus }> = [
  { label: 'All', value: '' },
  { label: 'Upcoming', value: 'SCHEDULED' },
  { label: 'Ready', value: 'READY' },
  { label: 'Live', value: 'IN_PROGRESS' },
  { label: 'Completed', value: 'COMPLETED' },
];

export function AssignedMatchesView() {
  const { api } = useAuth();
  const [status, setStatus] = useState<'' | MatchStatus>('');
  const resource = useAdminResource(() => scorerApi.assigned(api, status || undefined), [api, status]);

  return <div className="space-y-4">
    <PageHeading eyebrow="Scorer" title="Assigned matches" description="Open a match to record its server-authoritative result over HTTP." action={<Button variant="outline" onClick={() => void resource.reload()} disabled={resource.loading}><RefreshCw className="size-4" />Refresh</Button>} />
    <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Match status filter">
      {filters.map((filter) => <Button key={filter.label} size="sm" variant={status === filter.value ? 'default' : 'outline'} onClick={() => setStatus(filter.value)}>{filter.label}</Button>)}
    </div>
    {resource.data === null && resource.loading ? <LoadingState label="Loading assigned matches…" /> : null}
    {resource.error && resource.data === null ? <div className="space-y-3"><ErrorState title="Assigned matches unavailable" description={errorMessage(resource.error)} /><Button onClick={() => void resource.reload()}>Retry</Button></div> : null}
    {resource.data?.data.length === 0 ? <EmptyState title="No assigned matches" description="Matches assigned directly, by court, or by category will appear here." /> : null}
    <div className="grid gap-3 sm:grid-cols-2">
      {resource.data?.data.map((match) => <Card key={match.id} className="overflow-hidden">
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">{match.context.tournament.name}</p><CardTitle className="mt-1 text-lg">{match.context.category.name} · {match.roundLabel}</CardTitle></div><Badge variant={match.status === 'CANCELLED' ? 'destructive' : match.status === 'IN_PROGRESS' ? 'default' : 'secondary'}>{match.status.replaceAll('_', ' ')}</Badge></div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center"><p className="font-semibold">{match.context.homeTeam?.displayName ?? 'TBD'}</p><span className="text-xs text-slate-400">vs</span><p className="font-semibold">{match.context.awayTeam?.displayName ?? 'TBD'}</p></div>
          <div className="grid gap-1 text-sm text-slate-600"><p className="flex items-center gap-2"><MapPin className="size-4" />{match.context.court?.name ?? 'Court not assigned'}</p><p className="flex items-center gap-2"><CalendarClock className="size-4" />{match.scheduledAt ? new Date(match.scheduledAt).toLocaleString() : 'Time not scheduled'}</p></div>
          <Button asChild className="w-full" size="lg"><Link href={`/scorer/matches/${match.id}`}>Open match</Link></Button>
        </CardContent>
      </Card>)}
    </div>
  </div>;
}
