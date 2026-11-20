'use client';

import type { BracketSlot, BracketView, MatchSummary } from '@tournament/contracts';
import { Check, GitBranch, Medal, Trophy } from 'lucide-react';
import Link from 'next/link';

import { DownloadLink } from '@/components/admin/download-link';
import { errorMessage } from '@/components/admin/feedback';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError, type ApiClient } from '@/lib/api/client';
import { matchStatusLabel } from '@/lib/labels';
import { isTie, scoreOf } from '@/lib/team-tie';
import { cn } from '@/lib/utils';

const STATUS_STYLE: Record<MatchSummary['status'], string> = {
  SCHEDULED: 'bg-slate-100 text-slate-600',
  READY: 'bg-sky-100 text-sky-700',
  IN_PROGRESS: 'bg-red-100 text-red-700',
  COMPLETED: 'bg-brand-100 text-brand-700',
  CANCELLED: 'bg-slate-200 text-slate-500',
};

export function BracketAdminView({ api, categoryId, hasKnockout = true }: { api: ApiClient; categoryId: string; hasKnockout?: boolean }) {
  const resource = useAdminResource(async () => {
    const [teams, bracket, configuration] = await Promise.all([
      adminApi.teams.list(api, categoryId),
      adminApi.competition.bracket(api, categoryId).catch((error: unknown) => {
        if (error instanceof ApiClientError && error.status === 404) return null;
        throw error;
      }),
      adminApi.categories.configuration(api, categoryId),
    ]);
    return {
      bracket,
      names: new Map(teams.data.map((team) => [team.id, team.displayName])),
      overriddenRounds: new Set(configuration.knockout.roundOverrides.map((override) => override.roundNumber)),
    };
  }, [api, categoryId]);
  useRealtimeInvalidation({ scope: 'CATEGORY', id: categoryId }, () => { void resource.reload(); });
  if (!resource.data) return resource.error ? <ErrorState description={errorMessage(resource.error)} /> : <LoadingState label="Memuat bagan…" />;
  if (!resource.data.bracket) return hasKnockout
    ? <EmptyState title="Bagan belum dibuat" description="Selesaikan fase grup, aktifkan babak gugur, lalu susun bagan di tab Babak & undian." />
    : <EmptyState title="Tanpa babak gugur" description="Format kategori ini fase grup saja — juara ditentukan dari klasemen grup di tab Klasemen." />;
  const view = resource.data.bracket;
  const names = resource.data.names;
  const overriddenRounds = resource.data.overriddenRounds;
  const name = (teamId: string | null) => (teamId === null ? null : names.get(teamId) ?? teamId);
  const main = view.bracket.rounds.filter((round) => round.section === 'MAIN');
  const thirdPlace = view.bracket.rounds.filter((round) => round.section === 'THIRD_PLACE' && round.hasMatches);
  const played = view.matches.filter((match) => match.status === 'COMPLETED').length;

  return <div className="min-w-0 space-y-6">
    <div className="rounded-3xl bg-slate-950 p-5 text-white shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="flex items-center gap-3 text-xl font-bold"><GitBranch aria-hidden="true" className="size-6 text-brand-300" />Perjalanan menuju juara</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="bg-white/10 text-white">{view.bracket.size} posisi</Badge>
          <DownloadLink href={`/print/categories/${categoryId}/bracket`} label="Unduh / cetak bagan" />
        </div>
      </div>
      <p className="mt-2 text-sm text-slate-300">{played} dari {view.matches.length} pertandingan selesai</p>
      <div role="progressbar" aria-label="Pertandingan selesai" aria-valuenow={played} aria-valuemin={0} aria-valuemax={Math.max(1, view.matches.length)} className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-brand-400 motion-safe:transition-all" style={{ width: view.matches.length ? (played / view.matches.length * 100) + '%' : '0%' }} /></div>
    </div>
    {view.championTeamId
      ? <Card className="overflow-hidden rounded-3xl border-amber-200 bg-gradient-to-r from-amber-50 via-white to-yellow-50 shadow-sm"><CardContent className="flex items-center gap-4 p-6"><Trophy className="size-10 text-amber-500" /><div><p className="text-sm font-medium uppercase tracking-wide text-amber-700">Juara</p><p className="text-2xl font-bold text-slate-900">{name(view.championTeamId)}</p></div></CardContent></Card>
      : null}
    <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
      <CardHeader className="border-b border-slate-100 p-5 sm:p-6"><CardTitle>Bagan sistem gugur</CardTitle><CardDescription>Pemenang otomatis maju ke kanan saat pertandingan selesai. Klik pertandingan untuk mengatur jadwal atau pencatat skor. Geser bagan untuk melihat babak berikutnya.</CardDescription></CardHeader>
      <CardContent className="bg-slate-50/70 p-3 sm:p-6">
        <div role="region" aria-label="Bagan pertandingan, geser untuk melihat semua babak" tabIndex={0} className="scroll-shadow flex gap-8 overflow-x-auto rounded-xl pb-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          {main.map((round) => {
            const slots = slotsOf(view, round.roundNumber, 'MAIN');
            return <div key={round.roundNumber} className="flex w-72 shrink-0 flex-col sm:w-80">
              <p className="mb-5 flex min-h-12 flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center text-xs font-bold uppercase tracking-wider text-slate-800 shadow-sm">
                {round.name}
                {overriddenRounds.has(round.roundNumber) && <Badge variant="outline" className="text-[10px] font-semibold uppercase tracking-wide text-brand-700">Skor khusus</Badge>}
              </p>
              <div className="flex flex-1 flex-col justify-around gap-5">
                {round.hasMatches
                  ? pairs(slots).map(([home, away]) => <MatchCard key={home.id} home={home} away={away} match={matchFor(view, home)} name={name} />)
                  : slots.map((slot) => <div key={slot.id} className="rounded-2xl border border-amber-200 bg-gradient-to-b from-amber-50 to-white p-6 text-center shadow-sm"><Trophy className="mx-auto mb-1 size-5 text-amber-500" /><p className="font-semibold">{name(slot.teamId) ?? 'Belum ditentukan'}</p></div>)}
              </div>
            </div>;
          })}
        </div>
      </CardContent>
    </Card>
    {thirdPlace.length > 0 && <Card className="rounded-3xl border-slate-200 shadow-sm">
      <CardHeader><CardTitle className="flex items-center gap-2"><Medal className="size-5 text-amber-700" />Perebutan juara 3</CardTitle><CardDescription>Dimainkan oleh dua tim yang kalah di semifinal.</CardDescription></CardHeader>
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
  const body = <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm motion-safe:transition-all hover:border-brand-300 hover:shadow-md">
    <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
      <span>{match ? (match.scheduledAt ? new Date(match.scheduledAt).toLocaleString('id-ID', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'Belum dijadwalkan') : (home.isBye || away.isBye) ? 'Bye — otomatis lolos' : 'Menunggu pertandingan'}</span>
      {match && <span className="flex items-center gap-1.5">{isTie(match) && <span className="font-semibold text-slate-600">Beregu · skor partai</span>}<span className={cn('rounded-full px-2 py-0.5 font-semibold', STATUS_STYLE[match.status])}>{matchStatusLabel[match.status]}</span></span>}
    </div>
    <Side slot={home} sets={match ? scoreOf(match).home : undefined} winner={match?.winnerTeamId} label={name(home.teamId)} />
    <Side slot={away} sets={match ? scoreOf(match).away : undefined} winner={match?.winnerTeamId} label={name(away.teamId)} />
  </div>;
  return match ? <Link href={`/admin/matches/${match.id}`} className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2">{body}</Link> : body;
}

function Side({ slot, sets, winner, label }: { slot: BracketSlot; sets: number | undefined; winner: string | null | undefined; label: string | null }) {
  const won = slot.teamId !== null && winner === slot.teamId;
  const lost = winner !== null && winner !== undefined && slot.teamId !== null && winner !== slot.teamId;
  return <div className={cn('flex min-h-14 items-center justify-between gap-3 border-b border-slate-100 px-3 py-3 text-sm last:border-0', won && 'bg-brand-50 font-semibold text-brand-900', lost && 'text-slate-400')}>
    <span className="flex min-w-0 items-center gap-2">{won && <Check aria-label="Pemenang" className="size-3.5 shrink-0 text-brand-700" />}
      {slot.seedNumber && <span className="rounded bg-slate-100 px-1.5 text-[10px] font-bold text-slate-500">{slot.seedNumber}</span>}
      <span className="break-words leading-snug">{label ?? (slot.isBye ? 'BYE' : 'Belum ditentukan')}</span>
    </span>
    {sets !== undefined && slot.teamId !== null && <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg text-lg font-bold tabular-nums", won ? "bg-brand-700 text-white" : "bg-slate-100 text-slate-700")}>{sets}</span>}
  </div>;
}
