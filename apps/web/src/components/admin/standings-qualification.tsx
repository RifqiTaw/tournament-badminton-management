'use client';

import type { QualificationResult, RecordTieBreakRequest, StandingsTable } from '@tournament/contracts';
import { ArrowDown, ArrowUp, Info } from 'lucide-react';
import { useState } from 'react';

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
  return <div className="space-y-5">{!anyPlayed && <div role="status" className="flex gap-2 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900"><Info className="mt-0.5 size-4 shrink-0" />Grup sudah diundi tapi belum ada pertandingan yang selesai. Tabel di bawah terisi otomatis saat hasil masuk{hasKnockout ? ', dan daftar tim yang lolos muncul setelah semua pertandingan grup selesai' : ''}.</div>}{hasKnockout && <QualificationCard qualification={resource.data.qualification} names={resource.data.names} />}{tables.map((table) => <StandingsCard key={table.groupId} api={api} table={table} names={resource.data!.names} hasKnockout={hasKnockout} onResolved={() => resource.reload()} />)}</div>;
}

function QualificationCard({ qualification, names }: { qualification: QualificationResult; names: Map<string, string> }) {
  return <Card className={qualification.status === 'BLOCKED' ? 'border-amber-300' : 'border-emerald-200'}><CardHeader><CardTitle>Kualifikasi</CardTitle><CardDescription>{qualification.status === 'RESOLVED' ? 'Urutan tim yang lolos ke babak gugur.' : qualification.message}</CardDescription></CardHeader><CardContent>{qualification.status === 'RESOLVED' ? <div className="grid gap-2 sm:grid-cols-2">{qualification.qualifiers.map((qualifier) => <div key={qualifier.teamId} className="flex justify-between rounded-lg bg-slate-50 p-3 text-sm"><span>{qualifier.seed}. {names.get(qualifier.teamId) ?? qualifier.teamId}</span><Badge variant="outline">Peringkat grup {qualifier.groupRank}</Badge></div>)}</div> : <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900"><p className="font-semibold">Tertahan: {qualification.message}</p>{qualification.blockedBy?.tieGroupId && <p>Ada hasil seri yang perlu diputuskan di tabel grup di bawah.</p>}</div>}</CardContent></Card>;
}

function StandingsCard({ api, table, names, hasKnockout, onResolved }: { api: ApiClient; table: StandingsTable; names: Map<string, string>; hasKnockout: boolean; onResolved: () => Promise<unknown> }) {
  return <Card><CardHeader><div className="flex justify-between gap-3"><div><CardTitle>{table.groupName}</CardTitle><CardDescription>{table.isComplete ? 'Semua pertandingan grup sudah selesai.' : 'Klasemen masih sementara.'}</CardDescription></div><Badge variant="outline">{table.isComplete ? 'Selesai' : 'Berjalan'}</Badge></div></CardHeader><CardContent className="space-y-4"><Table><TableHeader><TableRow><TableHead>#</TableHead><TableHead>Tim</TableHead><TableHead title="Main">M</TableHead><TableHead title="Menang">Mn</TableHead><TableHead title="Kalah">K</TableHead><TableHead>Gim</TableHead><TableHead>Poin</TableHead><TableHead title="Poin klasemen">Pts</TableHead>{hasKnockout && <TableHead>Kualifikasi</TableHead>}</TableRow></TableHeader><TableBody>{table.rows.map((row) => <TableRow key={row.teamId} className={row.isTied ? 'bg-amber-50' : undefined}><TableCell>{row.rank}</TableCell><TableCell className="font-medium">{names.get(row.teamId) ?? row.teamId}</TableCell><TableCell>{row.played}</TableCell><TableCell>{row.wins}</TableCell><TableCell>{row.losses}</TableCell><TableCell>{row.setsWon}–{row.setsLost}</TableCell><TableCell>{row.pointsFor}–{row.pointsAgainst}</TableCell><TableCell>{row.matchPoints}</TableCell>{hasKnockout && <TableCell><Badge variant={row.qualificationStatus === 'TIE_UNRESOLVED' ? 'destructive' : 'outline'}>{qualificationStatusLabel[row.qualificationStatus]}</Badge></TableCell>}</TableRow>)}</TableBody></Table>{table.unresolvedTies.map((tie) => <TieResolution key={tie.tieGroupId} api={api} groupId={table.groupId} tie={tie} names={names} onResolved={onResolved} />)}</CardContent></Card>;
}

function TieResolution({ api, groupId, tie, names, onResolved }: { api: ApiClient; groupId: string; tie: StandingsTable['unresolvedTies'][number]; names: Map<string, string>; onResolved: () => Promise<unknown> }) {
  const mutation = useAdminMutation();
  const [ordered, setOrdered] = useState([...tie.teamIds]);
  const [method, setMethod] = useState<RecordTieBreakRequest['method']>('COMMITTEE_DECISION');
  const [reason, setReason] = useState('');
  function move(index: number, offset: number) { const next = [...ordered]; const target = index + offset; if (target < 0 || target >= next.length) return; [next[index], next[target]] = [next[target]!, next[index]!]; setOrdered(next); }
  async function submit() { const result = await mutation.run(() => adminApi.competition.tieBreak(api, groupId, { tieGroupId: tie.tieGroupId, orderedTeamIds: ordered, method, reason }), 'Keputusan hasil seri dicatat.'); if (result) await onResolved(); }
  return <div className="rounded-xl border border-amber-300 bg-amber-50 p-4"><p className="font-semibold text-amber-950">Hasil seri di peringkat {tie.rank}{tie.blocksQualification ? ' · menahan kualifikasi' : ''}</p><p className="mt-1 text-sm text-amber-800">Urutkan tim yang seri; server mengecek daftar ini sama persis dengan tim yang seri.</p><div className="my-3 space-y-2">{ordered.map((teamId, index) => <div key={teamId} className="flex items-center justify-between rounded-lg bg-white p-2 text-sm"><span>{index + 1}. {names.get(teamId) ?? teamId}</span><span className="flex gap-1"><Button aria-label="Naikkan" size="icon" variant="ghost" onClick={() => move(index, -1)}><ArrowUp className="size-4" /></Button><Button aria-label="Turunkan" size="icon" variant="ghost" onClick={() => move(index, 1)}><ArrowDown className="size-4" /></Button></span></div>)}</div><div className="grid gap-3 sm:grid-cols-2"><Field label="Cara memutuskan"><select className={selectClassName} value={method} onChange={(event) => setMethod(event.target.value as RecordTieBreakRequest['method'])}><option value="COMMITTEE_DECISION">Keputusan panitia</option><option value="DRAWN_LOT">Undian</option><option value="PLAYOFF_RESULT">Hasil pertandingan tambahan</option></select></Field><Field label="Alasan"><Textarea className="min-h-20" value={reason} onChange={(event) => setReason(event.target.value)} /></Field></div><Feedback error={mutation.error} success={mutation.success} /><Button className="mt-3" disabled={mutation.pending || reason.trim().length < 3} onClick={() => void submit()}>{mutation.pending ? 'Mencatat…' : 'Catat keputusan'}</Button></div>;
}
