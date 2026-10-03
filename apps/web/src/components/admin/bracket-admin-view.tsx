'use client';

import type { BracketSlot, BracketView, MatchSummary } from '@tournament/contracts';
import { Medal, Trophy } from 'lucide-react';
import Link from 'next/link';

import { errorMessage } from '@/components/admin/feedback';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError, type ApiClient } from '@/lib/api/client';
import { cn } from '@/lib/utils';

const STATUS_STYLE: Record<MatchSummary['status'], string> = {
  SCHEDULED: 'bg-slate-100 text-slate-600',
  READY: 'bg-sky-100 text-sky-700',
  IN_PROGRESS: 'bg-red-100 text-red-700',
  COMPLETED: 'bg-emerald-100 text-emerald-700',
  CANCELLED: 'bg-slate-200 text-slate-500',
};

export function BracketAdminView({ api, categoryId }: { api: ApiClient; categoryId: string }) {
  const resource = useAdminResource(async () => {
    const [teams, bracket] = await Promise.all([
      adminApi.teams.list(api, categoryId),
      adminApi.competition.bracket(api, categoryId).catch((error: unknown) => {
        if (error instanceof ApiClientError && error.status === 404) return null;
        throw error;
      }),
    ]);
    return { bracket, names: new Map(teams.data.map((team) => [team.id, team.displayName])) };
  }, [api, categoryId]);
  useRealtimeInvalidation({ scope: 'CATEGORY', id: categoryId }, () => { void resource.reload(); });
  if (!resource.data) return resource.error ? <ErrorState description={errorMessage(resource.error)} /> : <LoadingState label="Loading bracket…" />;
  if (!resource.data.bracket) return <EmptyState title="Bracket not generated yet" description="Complete the group stage, activate the knockout stage and arrange the bracket on the Stages & draw tab." />;
  const view = resource.data.bracket;
  const names = resource.data.names;
  const name = (teamId: string | null) => (teamId === null ? null : names.get(teamId) ?? teamId);
  const main = view.bracket.rounds.filter((round) => round.section === 'MAIN');
  const thirdPlace = view.bracket.rounds.filter((round) => round.section === 'THIRD_PLACE' && round.hasMatches);
  const played = view.matches.filter((match) => match.status === 'COMPLETED').length;

  return <div className="space-y-5">
    {view.championTeamId
      ? <Card className="border-amber-300 bg-gradient-to-r from-amber-50 to-yellow-50"><CardContent className="flex items-center gap-4 p-6"><Trophy className="size-10 text-amber-500" /><div><p className="text-sm font-medium uppercase tracking-wide text-amber-700">Champion</p><p className="text-2xl font-bold text-slate-900">{name(view.championTeamId)}</p></div></CardContent></Card>
      : <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600"><Badge variant="outline">Bracket of {view.bracket.size}</Badge><Badge variant="outline">{view.bracket.seedingStrategy.replaceAll('_', ' ')} placement</Badge><span>{played} of {view.matches.length} matches finished</span></div>}
    <Card>
      <CardHeader><CardTitle>Knockout bracket</CardTitle><CardDescription>Winners move right automatically when a match is completed. Click a match to schedule it or assign a scorer.</CardDescription></CardHeader>
      <CardContent>
        <div className="flex gap-6 overflow-x-auto pb-2">
          {main.map((round) => {
            const slots = slotsOf(view, round.roundNumber, 'MAIN');
            return <div key={round.roundNumber} className="flex min-w-60 flex-1 flex-col">
              <p className="mb-3 text-center text-xs font-bold uppercase tracking-wider text-slate-500">{round.name}</p>
              <div className="flex flex-1 flex-col justify-around gap-4">
                {round.hasMatches
                  ? pairs(slots).map(([home, away]) => <MatchCard key={home.id} home={home} away={away} match={matchFor(view, home)} name={name} />)
                  : slots.map((slot) => <div key={slot.id} className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3 text-center"><Trophy className="mx-auto mb-1 size-5 text-amber-500" /><p className="font-semibold">{name(slot.teamId) ?? 'To be decided'}</p></div>)}
              </div>
            </div>;
          })}
        </div>
      </CardContent>
    </Card>
    {thirdPlace.length > 0 && <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><Medal className="size-5 text-amber-700" />Third-place match</CardTitle><CardDescription>Played by the two semi-final losers.</CardDescription></CardHeader>
      <CardContent className="max-w-sm">
        {thirdPlace.map((round) => pairs(slotsOf(view, round.roundNumber, 'THIRD_PLACE')).map(([home, away]) => <MatchCard key={home.id} home={home} away={away} match={matchFor(view, home)} name={name} />))}
      </CardContent>
    </Card>}
  </div>;
}

function slotsOf(view: BracketView, roundNumber: number, section: BracketSlot['section']): BracketSlot[] {
  return view.bracket.slots.filter((slot) => slot.roundNumber === roundNumber && slot.section === section).sort((a, b) => a.slotIndex - b.slotIndex);
}

function pairs(slots: BracketSlot[]): Array<[BracketSlot, BracketSlot]> {
  const result: Array<[BracketSlot, BracketSlot]> = [];
  for (let index = 0; index + 1 < slots.length; index += 2) result.push([slots[index]!, slots[index + 1]!]);
  return result;
}

/** A bracket match is keyed by the first (odd) slot of its pair. */
function matchFor(view: BracketView, first: BracketSlot): MatchSummary | undefined {
  return view.matches.find((match) => match.bracketSlotId === first.id);
}

function MatchCard({ home, away, match, name }: { home: BracketSlot; away: BracketSlot; match: MatchSummary | undefined; name: (teamId: string | null) => string | null }) {
  const body = <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition hover:border-emerald-300 hover:shadow">
    <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">
      <span>{match ? (match.scheduledAt ? new Date(match.scheduledAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'Not scheduled') : 'Bye — advances automatically'}</span>
      {match && <span className={cn('rounded-full px-2 py-0.5 font-semibold', STATUS_STYLE[match.status])}>{match.status === 'IN_PROGRESS' ? 'LIVE' : match.status.replaceAll('_', ' ')}</span>}
    </div>
    <Side slot={home} sets={match?.homeSetsWon} winner={match?.winnerTeamId} label={name(home.teamId)} />
    <Side slot={away} sets={match?.awaySetsWon} winner={match?.winnerTeamId} label={name(away.teamId)} />
  </div>;
  return match ? <Link href={`/admin/matches/${match.id}`} className="block">{body}</Link> : body;
}

function Side({ slot, sets, winner, label }: { slot: BracketSlot; sets: number | undefined; winner: string | null | undefined; label: string | null }) {
  const won = slot.teamId !== null && winner === slot.teamId;
  const lost = winner !== null && winner !== undefined && slot.teamId !== null && winner !== slot.teamId;
  return <div className={cn('flex items-center justify-between gap-2 px-3 py-2 text-sm', won && 'bg-emerald-50 font-semibold text-emerald-900', lost && 'text-slate-400')}>
    <span className="flex min-w-0 items-center gap-2">
      {slot.seedNumber && <span className="rounded bg-slate-100 px-1.5 text-[10px] font-bold text-slate-500">{slot.seedNumber}</span>}
      <span className="truncate">{label ?? (slot.isBye ? 'BYE' : 'TBD')}</span>
    </span>
    {sets !== undefined && slot.teamId !== null && <span className="font-mono tabular-nums">{sets}</span>}
  </div>;
}
