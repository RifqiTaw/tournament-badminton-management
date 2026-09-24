'use client';

import { Trophy } from 'lucide-react';

import { errorMessage } from '@/components/admin/feedback';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError, type ApiClient } from '@/lib/api/client';

export function BracketAdminView({ api, categoryId }: { api: ApiClient; categoryId: string }) {
  const resource = useAdminResource(async () => { const [teams, bracket] = await Promise.all([adminApi.teams.list(api, categoryId), adminApi.competition.bracket(api, categoryId).catch((error: unknown) => { if (error instanceof ApiClientError && error.status === 404) return null; throw error; })]); return { bracket, names: new Map(teams.data.map((team) => [team.id, team.displayName])) }; }, [api, categoryId]);
  useRealtimeInvalidation({ scope: 'CATEGORY', id: categoryId }, () => { void resource.reload(); });
  if (resource.loading || !resource.data) return <LoadingState label="Loading bracket…" />;
  if (resource.error) return <ErrorState description={errorMessage(resource.error)} />;
  if (!resource.data.bracket) return <EmptyState title="Bracket not generated" description="Activate the knockout stage and generate its bracket from the Stages tab." />;
  const view = resource.data.bracket;
  const names = resource.data.names;
  return <div className="space-y-5">{view.championTeamId && <Card className="border-amber-300 bg-amber-50"><CardContent className="flex items-center gap-4 p-6"><Trophy className="size-9 text-amber-600" /><div><p className="text-sm text-amber-800">Champion</p><p className="text-xl font-bold">{names.get(view.championTeamId) ?? view.championTeamId}</p></div></CardContent></Card>}<div className="flex gap-4 overflow-x-auto pb-3">{view.bracket.rounds.map((round) => <Card key={`${round.section}-${round.roundNumber}`} className="min-w-72 flex-1"><CardHeader><CardTitle>{round.name}</CardTitle><CardDescription>{round.section.replaceAll('_', ' ')} · {round.slotCount} slots</CardDescription></CardHeader><CardContent className="space-y-2">{view.bracket.slots.filter((slot) => slot.roundNumber === round.roundNumber && slot.section === round.section).map((slot) => <div key={slot.id} className="rounded-lg border border-slate-200 p-3 text-sm"><div className="flex justify-between gap-2"><span className="font-semibold">Round {slot.roundNumber} · Slot {slot.slotIndex}</span>{slot.seedNumber && <Badge variant="outline">Seed {slot.seedNumber}</Badge>}</div><p className="mt-1">{slot.teamId ? names.get(slot.teamId) ?? slot.teamId : slot.isBye ? 'BYE' : 'TBD'}</p><p className="mt-1 text-xs text-slate-500">Source: {slot.sourceType}{slot.sourceRef ? ` · ${JSON.stringify(slot.sourceRef)}` : ''}</p></div>)}</CardContent></Card>)}</div><Card><CardHeader><CardTitle>Bracket matches</CardTitle><CardDescription>Progression and winners are read from the server; structural positions are displayed as round/slot labels and never treated as UUIDs.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-2">{view.matches.map((match) => <div key={match.id} className="rounded-xl border border-slate-200 p-4"><div className="flex justify-between"><p className="font-semibold">{match.roundLabel}</p><Badge variant="outline">{match.status}</Badge></div><p className="mt-2 text-sm">{names.get(match.homeTeamId ?? '') ?? 'TBD'} <span className="text-slate-400">vs</span> {names.get(match.awayTeamId ?? '') ?? 'TBD'}</p>{match.winnerTeamId && <p className="mt-2 text-sm font-semibold text-emerald-700">Winner: {names.get(match.winnerTeamId) ?? match.winnerTeamId}</p>}</div>)}</CardContent></Card></div>;
}
