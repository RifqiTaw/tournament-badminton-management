'use client';

import type { QualificationResult, RecordTieBreakRequest, StandingsTable } from '@tournament/contracts';
import { ArrowDown, ArrowUp, Info, Medal, Trophy } from 'lucide-react';
import { useState } from 'react';

import { DownloadLink } from '@/components/admin/download-link';
import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';
import type { ApiClient } from '@/lib/api/client';
import { qualificationStatusLabel } from '@/lib/labels';

export function StandingsQualification({ api, categoryId, hasKnockout = true }: { api: ApiClient; categoryId: string; hasKnockout?: boolean }) {
  const resource = useAdminResource(async () => { const [standings, qualification, teams] = await Promise.all([adminApi.competition.standings(api, categoryId), adminApi.competition.qualification(api, categoryId), adminApi.teams.list(api, categoryId)]); return { standings, qualification, names: new Map(teams.data.map((team) => [team.id, team.displayName])) }; }, [api, categoryId]);
  useRealtimeInvalidation({ scope: 'CATEGORY', id: categoryId }, () => { void resource.reload(); });
  if (resource.error && !resource.data) return <ErrorState description={errorMessage(resource.error)} />;
  if (!resource.data) return <LoadingState label="Memuat klasemen dan kualifikasi…" />;
  const { tables } = resource.data.standings;
  // No groups exist until the group stage is activated (draw + fixtures); single-elimination categories never have any.
  if (tables.length === 0) return <EmptyState title="Belum ada klasemen" description="Klasemen grup muncul setelah fase grup diaktifkan di tab Babak & undian (undi grup, lalu aktifkan). Kategori sistem gugur saja tidak punya klasemen — ikuti perkembangannya di tab Bagan." />;
  const anyPlayed = tables.some((table) => table.rows.some((row) => row.played > 0));
  return <div className="min-w-0 space-y-6"><div className="rounded-3xl bg-slate-950 p-5 text-white shadow-sm sm:p-6"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="flex items-center gap-3 text-xl font-bold"><Medal aria-hidden="true" className="size-6 text-brand-300" />Klasemen kategori</h2><div className="flex flex-wrap items-center gap-2"><Badge className="bg-white/10 text-white">{tables.length} grup</Badge><DownloadLink href={`/print/categories/${categoryId}/standings`} label="Unduh / cetak klasemen" /></div></div><p className="mt-2 text-sm leading-relaxed text-slate-300">Pantau peringkat, hasil pertandingan, dan selisih skor tiap tim. Peringkat diperbarui saat hasil pertandingan masuk.</p></div>{!anyPlayed && <div role="status" className="flex gap-2 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900"><Info className="mt-0.5 size-4 shrink-0" />Grup sudah diundi tapi belum ada pertandingan yang selesai. Tabel di bawah terisi otomatis saat hasil masuk{hasKnockout ? ', dan daftar tim yang lolos muncul setelah semua pertandingan grup selesai' : ''}.</div>}{hasKnockout && <QualificationCard qualification={resource.data.qualification} names={resource.data.names} />}{tables.map((table) => <StandingsCard key={table.groupId} api={api} table={table} names={resource.data!.names} hasKnockout={hasKnockout} onResolved={() => resource.reload()} />)}</div>;
}

function QualificationCard({ qualification, names }: { qualification: QualificationResult; names: Map<string, string> }) {
  return <Card className={qualification.status === 'BLOCKED' ? 'rounded-3xl border-amber-200 shadow-sm' : 'rounded-3xl border-brand-200 shadow-sm'}><CardHeader><CardTitle className="flex items-center gap-2"><Trophy aria-hidden="true" className="size-5 text-brand-700" />Kualifikasi</CardTitle><CardDescription>{qualification.status === 'RESOLVED' ? 'Urutan tim yang lolos ke babak gugur.' : qualification.message}</CardDescription></CardHeader><CardContent>{qualification.status === 'RESOLVED' ? <div className="grid gap-2 sm:grid-cols-2">{qualification.qualifiers.map((qualifier) => <div key={qualifier.teamId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-100 bg-brand-50/50 p-4 text-sm font-medium"><span>{qualifier.seed}. {names.get(qualifier.teamId) ?? qualifier.teamId}</span><Badge variant="outline">Peringkat grup {qualifier.groupRank}</Badge></div>)}</div> : <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900"><p className="font-semibold">Tertahan: {qualification.message}</p>{qualification.blockedBy?.tieGroupId && <p>Ada hasil seri yang perlu diputuskan di tabel grup di bawah.</p>}</div>}</CardContent></Card>;
}

function StandingsCard({ api, table, names, hasKnockout, onResolved }: { api: ApiClient; table: StandingsTable; names: Map<string, string>; hasKnockout: boolean; onResolved: () => Promise<unknown> }) {
  return (
    <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
      <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><CardTitle className="flex items-center gap-2"><Medal aria-hidden="true" className="size-5 text-brand-700" />{table.groupName}</CardTitle><CardDescription className="mt-2">{table.isComplete ? 'Semua pertandingan grup sudah selesai.' : 'Klasemen masih sementara.'}</CardDescription></div>
          <Badge variant={table.isComplete ? 'default' : 'secondary'}>{table.isComplete ? 'Selesai' : 'Berjalan'}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 p-0 pb-5">
        <Table className="min-w-[760px] tabular-nums">
          <TableHeader className="bg-slate-950 text-xs uppercase tracking-wide [&_th]:text-slate-300">
            <TableRow className="hover:bg-transparent"><TableHead>#</TableHead><TableHead>Tim / pasangan</TableHead><TableHead title="Main">Main</TableHead><TableHead title="Menang">Mn</TableHead><TableHead title="Kalah">K</TableHead><TableHead>Gim</TableHead><TableHead>Poin</TableHead><TableHead title="Poin klasemen">Pts</TableHead>{hasKnockout && <TableHead>Kualifikasi</TableHead>}</TableRow>
          </TableHeader>
          <TableBody>{table.rows.map((row) => (
            <TableRow key={row.teamId} className={row.isTied ? 'bg-amber-50 hover:bg-amber-100/60' : undefined}>
              <TableCell><span className={row.rank === 1 ? 'flex size-8 items-center justify-center rounded-lg bg-brand-700 font-bold text-white' : 'flex size-8 items-center justify-center rounded-lg bg-slate-100 font-semibold text-slate-600'}>{row.rank}</span></TableCell>
              <TableCell className="min-w-52 max-w-80 font-semibold text-slate-900">{names.get(row.teamId) ?? row.teamId}{row.isTied && <p className="mt-1 text-xs font-normal text-amber-700">Peringkat seri</p>}</TableCell>
              <TableCell>{row.played}</TableCell><TableCell className="font-semibold text-brand-700">{row.wins}</TableCell><TableCell className="text-slate-500">{row.losses}</TableCell>
              <TableCell className="whitespace-nowrap">{row.setsWon} : {row.setsLost}</TableCell><TableCell className="whitespace-nowrap">{row.pointsFor} : {row.pointsAgainst}</TableCell>
              <TableCell className="bg-brand-50/60 text-lg font-bold text-brand-900">{row.matchPoints}</TableCell>
              {hasKnockout && <TableCell><Badge variant={row.qualificationStatus === 'TIE_UNRESOLVED' ? 'destructive' : 'outline'}>{qualificationStatusLabel[row.qualificationStatus]}</Badge></TableCell>}
            </TableRow>
          ))}</TableBody>
        </Table>
        <p className="px-5 text-xs leading-relaxed text-slate-500">Mn = menang, K = kalah, Pts = poin klasemen. Gim dan poin ditampilkan sebagai perolehan : kebobolan. Geser tabel untuk melihat semua kolom pada layar kecil.</p>
        <div className="space-y-4 px-4 sm:px-6">{table.unresolvedTies.map((tie) => <TieResolution key={tie.tieGroupId} api={api} groupId={table.groupId} tie={tie} names={names} onResolved={onResolved} />)}</div>
      </CardContent>
    </Card>
  );
}

function TieResolution({ api, groupId, tie, names, onResolved }: { api: ApiClient; groupId: string; tie: StandingsTable['unresolvedTies'][number]; names: Map<string, string>; onResolved: () => Promise<unknown> }) {
  const mutation = useAdminMutation();
  const [ordered, setOrdered] = useState([...tie.teamIds]);
  const [method, setMethod] = useState<RecordTieBreakRequest['method']>('COMMITTEE_DECISION');
  const [reason, setReason] = useState('');
  function move(index: number, offset: number) { const next = [...ordered]; const target = index + offset; if (target < 0 || target >= next.length) return; [next[index], next[target]] = [next[target]!, next[index]!]; setOrdered(next); }
  async function submit() { const result = await mutation.run(() => adminApi.competition.tieBreak(api, groupId, { tieGroupId: tie.tieGroupId, orderedTeamIds: ordered, method, reason }), 'Keputusan hasil seri dicatat.'); if (result) await onResolved(); }
  return <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:p-5"><p className="font-semibold text-amber-950">Hasil seri di peringkat {tie.rank}{tie.blocksQualification ? ' · menahan kualifikasi' : ''}</p><p className="mt-1 text-sm text-amber-800">Atur urutan tim dengan tombol panah, lalu pilih cara memutuskan dan tulis alasan keputusan.</p><div className="my-3 space-y-2">{ordered.map((teamId, index) => <div key={teamId} className="flex items-center justify-between rounded-lg bg-white p-2 text-sm"><span>{index + 1}. {names.get(teamId) ?? teamId}</span><span className="flex gap-1"><Button aria-label="Naikkan" disabled={index === 0 || mutation.pending} size="icon" variant="ghost" onClick={() => move(index, -1)}><ArrowUp className="size-4" /></Button><Button aria-label="Turunkan" disabled={index === ordered.length - 1 || mutation.pending} size="icon" variant="ghost" onClick={() => move(index, 1)}><ArrowDown className="size-4" /></Button></span></div>)}</div><div className="grid gap-3 sm:grid-cols-2"><Field label="Cara memutuskan"><select className={selectClassName} value={method} onChange={(event) => setMethod(event.target.value as RecordTieBreakRequest['method'])}><option value="COMMITTEE_DECISION">Keputusan panitia</option><option value="DRAWN_LOT">Undian</option><option value="PLAYOFF_RESULT">Hasil pertandingan tambahan</option></select></Field><Field label="Alasan"><Textarea className="min-h-20" value={reason} onChange={(event) => setReason(event.target.value)} /></Field></div><Feedback error={mutation.error} success={mutation.success} /><Button className="mt-3" disabled={mutation.pending || reason.trim().length < 3} onClick={() => void submit()}>{mutation.pending ? 'Mencatat…' : 'Catat keputusan'}</Button></div>;
}
