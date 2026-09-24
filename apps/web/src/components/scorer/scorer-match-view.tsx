'use client';

import type { ScorerMatch } from '@tournament/contracts';
import { ArrowLeft, Minus, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { errorMessage, Feedback } from '@/components/admin/feedback';
import { useAuth } from '@/components/auth/auth-provider';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { ApiClientError } from '@/lib/api/client';
import { scorerApi } from '@/lib/api/scorer';

function teamName(match: ScorerMatch, teamId: string | null) {
  if (teamId === match.homeTeamId) return match.context.homeTeam?.displayName ?? 'Home';
  if (teamId === match.awayTeamId) return match.context.awayTeam?.displayName ?? 'Away';
  return 'Not decided';
}

export function ScorerMatchView({ matchId }: { matchId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(() => scorerApi.get(api, matchId), [api, matchId]);
  const realtime = useRealtime();
  useRealtimeInvalidation(
    { scope: 'MATCH', id: matchId },
    () => { void resource.reload(); },
    resource.data?.revision,
  );
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function mutate(operation: (match: ScorerMatch) => Promise<ScorerMatch>, success: string) {
    if (locked.current || resource.data === null) return;
    locked.current = true;
    setPending(true);
    setNotice(null);
    setFailure(null);
    try {
      resource.setData(await operation(resource.data));
      setNotice(success);
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'STALE_REVISION') {
        try {
          resource.setData(await scorerApi.get(api, matchId));
          setFailure('This match changed on another device. The latest authoritative score has been loaded; review it before retrying.');
        } catch (refreshCause) {
          setFailure(`The score changed elsewhere, but refresh failed. ${errorMessage(refreshCause)}`);
        }
      } else {
        setFailure(errorMessage(cause));
      }
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  async function refetch() {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setFailure(null);
    try { resource.setData(await scorerApi.get(api, matchId)); }
    catch (cause) { setFailure(errorMessage(cause)); }
    finally { locked.current = false; setPending(false); }
  }

  if (resource.data === null && resource.loading) return <LoadingState label="Loading match…" />;
  if (resource.data === null) return <div className="space-y-3"><ErrorState title="Match unavailable" description={errorMessage(resource.error)} /><Button onClick={() => void resource.reload()}>Retry</Button></div>;

  const match = resource.data;
  const activeSet = match.sets.find((set) => set.status === 'IN_PROGRESS');
  const home = match.context.homeTeam?.displayName ?? 'Home / TBD';
  const away = match.context.awayTeam?.displayName ?? 'Away / TBD';
  const isTerminal = match.status === 'COMPLETED' || match.status === 'CANCELLED';
  const canStart = match.status === 'SCHEDULED' || match.status === 'READY';
  const canReportOutcome = !isTerminal && match.homeTeamId !== null && match.awayTeamId !== null;

  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-3"><Button asChild variant="ghost"><Link href="/scorer"><ArrowLeft className="size-4" />Assigned</Link></Button><div className="flex items-center gap-2"><Badge variant="outline">Live {realtime.status}</Badge><Button variant="outline" onClick={() => void refetch()} disabled={pending}><RefreshCw className="size-4" />Refresh</Button></div></div>
    <Card><CardHeader><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">{match.context.tournament.name} · {match.context.category.name}</p><CardTitle className="mt-1">{match.roundLabel}</CardTitle><CardDescription>{match.context.court?.name ?? 'Court not assigned'} · Revision {match.revision}</CardDescription></div><Badge variant={isTerminal && match.status === 'CANCELLED' ? 'destructive' : 'default'}>{match.status.replaceAll('_', ' ')}</Badge></div></CardHeader>
      <CardContent><div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-center"><div><p className="text-sm text-slate-500">Home</p><p className="text-lg font-bold">{home}</p><p className="mt-1 text-2xl font-black">{match.homeSetsWon}</p></div><p className="font-semibold text-slate-400">sets</p><div><p className="text-sm text-slate-500">Away</p><p className="text-lg font-bold">{away}</p><p className="mt-1 text-2xl font-black">{match.awaySetsWon}</p></div></div></CardContent>
    </Card>

    <Feedback error={failure} success={notice} />

    {isTerminal ? <Card><CardHeader><CardTitle>Final result</CardTitle><CardDescription>Normal scoring controls are locked.</CardDescription></CardHeader><CardContent className="text-center"><p className="text-2xl font-black">{home} {match.homeSetsWon}–{match.awaySetsWon} {away}</p><p className="mt-2 text-sm text-slate-600">Winner: {teamName(match, match.winnerTeamId)} · {match.resultType?.replaceAll('_', ' ') ?? match.status}</p></CardContent></Card> : null}

    {canStart ? <Card><CardHeader><CardTitle>Match control</CardTitle><CardDescription>The server will validate court, teams, and transition state.</CardDescription></CardHeader><CardContent><Button size="lg" className="w-full" disabled={pending} onClick={() => void mutate((current) => scorerApi.start(api, matchId, current.revision), 'Match started.')}>Start match</Button></CardContent></Card> : null}

    {match.status === 'IN_PROGRESS' && activeSet === undefined ? <Card><CardHeader><CardTitle>Next set</CardTitle><CardDescription>Start the next server-authorized set.</CardDescription></CardHeader><CardContent><Button size="lg" className="w-full" disabled={pending} onClick={() => void mutate((current) => scorerApi.startSet(api, matchId, current.revision), 'Set started.')}>Start next set</Button></CardContent></Card> : null}

    {match.status === 'IN_PROGRESS' && activeSet ? <LiveSet match={match} setNumber={activeSet.setNumber} pending={pending} mutate={mutate} /> : null}

    {match.sets.length > 0 ? <Card><CardHeader><CardTitle>{isTerminal ? 'Completed sets' : 'Set history'}</CardTitle></CardHeader><CardContent className="space-y-2">{match.sets.map((set) => <div key={set.setNumber} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-3 rounded-lg bg-slate-50 p-3 text-sm"><span>Set {set.setNumber}</span><strong>{set.homeScore}</strong><span>–</span><strong>{set.awayScore}</strong><Badge variant="secondary">{set.status.replaceAll('_', ' ')}</Badge></div>)}</CardContent></Card> : null}

    {!isTerminal ? <Card><CardHeader><CardTitle>Match outcomes</CardTitle><CardDescription>These actions are server-validated. Walkovers do not create synthetic rally scores.</CardDescription></CardHeader><CardContent className="grid gap-3 sm:grid-cols-3"><ConfirmAction label="Complete match" title="Complete this match?" description="The server will reject completion unless the recorded sets establish a valid result." disabled={pending} onConfirm={() => void mutate((current) => scorerApi.complete(api, matchId, current.revision), 'Match completed.')} /><TeamOutcome label="Report walkover" title="Confirm walkover" description="Choose the team conceding the walkover." match={match} disabled={pending || !canReportOutcome} onConfirm={(teamId) => void mutate((current) => scorerApi.walkover(api, matchId, teamId, current.revision), 'Walkover recorded.')} /><TeamOutcome label="Report retirement" title="Confirm retirement" description="Choose the retiring team. Played sets remain server-controlled." match={match} disabled={pending || !canReportOutcome} onConfirm={(teamId) => void mutate((current) => scorerApi.retire(api, matchId, teamId, current.revision), 'Retirement recorded.')} /></CardContent></Card> : null}
  </div>;
}

function LiveSet({ match, setNumber, pending, mutate }: { match: ScorerMatch; setNumber: number; pending: boolean; mutate: (operation: (match: ScorerMatch) => Promise<ScorerMatch>, success: string) => Promise<void> }) {
  const { api } = useAuth();
  const set = match.sets.find((candidate) => candidate.setNumber === setNumber)!;
  const [homeScore, setHomeScore] = useState(String(set.homeScore));
  const [awayScore, setAwayScore] = useState(String(set.awayScore));
  useEffect(() => {
    setHomeScore(String(set.homeScore));
    setAwayScore(String(set.awayScore));
  }, [set.awayScore, set.homeScore]);
  const home = match.context.homeTeam?.displayName ?? 'Home';
  const away = match.context.awayTeam?.displayName ?? 'Away';
  return <Card className="border-emerald-300"><CardHeader><CardTitle>Set {setNumber}</CardTitle><CardDescription>Tap once per rally. The API decides whether each score and completion is legal.</CardDescription></CardHeader><CardContent className="space-y-4">
    <div className="grid grid-cols-2 gap-3"><Button aria-label={`Point for ${home}`} className="h-32 flex-col text-lg" disabled={pending} onClick={() => void mutate((current) => scorerApi.point(api, match.id, setNumber, 'HOME', current.revision), `Point recorded for ${home}.`)}><span className="text-4xl font-black">{set.homeScore}</span>+ {home}</Button><Button aria-label={`Point for ${away}`} className="h-32 flex-col bg-sky-700 text-lg hover:bg-sky-800" disabled={pending} onClick={() => void mutate((current) => scorerApi.point(api, match.id, setNumber, 'AWAY', current.revision), `Point recorded for ${away}.`)}><span className="text-4xl font-black">{set.awayScore}</span>+ {away}</Button></div>
    <div className="grid gap-3 sm:grid-cols-2"><ConfirmAction label="Undo approximate point" title="Undo one point?" description="V1 has no point history. This approximates undo by decrementing the leading side. Use exact correction if needed." disabled={pending} icon={<Minus className="size-4" />} onConfirm={() => void mutate((current) => scorerApi.undo(api, match.id, setNumber, current.revision), 'Approximate undo applied.')} /><ConfirmAction label="Complete set" title="Complete this set?" description="The server will validate the score against this match's frozen rules." disabled={pending} onConfirm={() => void mutate((current) => scorerApi.completeSet(api, match.id, setNumber, current.revision), 'Set completed.')} /></div>
    <div className="rounded-xl border border-slate-200 p-4"><p className="font-semibold">Exact score correction</p><p className="mt-1 text-sm text-slate-500">Set the authoritative current score. This does not reconstruct point history.</p><div className="mt-3 grid grid-cols-2 gap-3"><label className="text-sm">{home}<Input aria-label="Correct home score" min={0} type="number" value={homeScore} onChange={(event) => setHomeScore(event.target.value)} /></label><label className="text-sm">{away}<Input aria-label="Correct away score" min={0} type="number" value={awayScore} onChange={(event) => setAwayScore(event.target.value)} /></label></div><Button variant="outline" className="mt-3 w-full" disabled={pending || homeScore === '' || awayScore === ''} onClick={() => void mutate((current) => scorerApi.updateScore(api, match.id, setNumber, Number(homeScore), Number(awayScore), current.revision), 'Score corrected.')}>Apply exact correction</Button></div>
  </CardContent></Card>;
}

function ConfirmAction({ label, title, description, disabled, icon, onConfirm }: { label: string; title: string; description: string; disabled: boolean; icon?: React.ReactNode; onConfirm: () => void }) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button variant="outline" disabled={disabled}>{icon}{label}</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button onClick={() => { setOpen(false); onConfirm(); }}>Confirm</Button></DialogFooter></DialogContent></Dialog>;
}

function TeamOutcome({ label, title, description, match, disabled, onConfirm }: { label: string; title: string; description: string; match: ScorerMatch; disabled: boolean; onConfirm: (teamId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [teamId, setTeamId] = useState(match.homeTeamId ?? '');
  return <Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button variant="outline" disabled={disabled}>{label}</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader><div className="grid gap-2"><Button variant={teamId === match.homeTeamId ? 'default' : 'outline'} onClick={() => setTeamId(match.homeTeamId ?? '')}>{match.context.homeTeam?.displayName ?? 'Home'}</Button><Button variant={teamId === match.awayTeamId ? 'default' : 'outline'} onClick={() => setTeamId(match.awayTeamId ?? '')}>{match.context.awayTeam?.displayName ?? 'Away'}</Button></div><DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button variant="destructive" disabled={!teamId} onClick={() => { setOpen(false); onConfirm(teamId); }}>Confirm outcome</Button></DialogFooter></DialogContent></Dialog>;
}
