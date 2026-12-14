'use client';

import type { MatchSummary, RelayCommandRequest } from '@tournament/contracts';
import { Undo2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, selectClassName } from '@/components/admin/form-field';
import { LineupOptions, requiredGender } from '@/components/lineup-options';
import { matchStatusLabel, resultTypeLabel } from '@/lib/labels';
import { rubberKindLabel } from '@/lib/team-tie';

type Send = (command: RelayCommandRequest['command'], reason?: string) => Promise<void>;
export function RelayPanel({ match, home, away, onCommand, pending = false }: {
  match: MatchSummary; home: string; away: string; onCommand?: Send; pending?: boolean;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const relay = match.relay;
  if (!relay) return null;
  const disabled = pending || busy;
  const send: Send = async (command, reason) => {
    if (!onCommand || locked.current) return;
    locked.current = true; setBusy(true); setFailure(null);
    try { await onCommand(command, reason); } catch (cause) { setFailure(cause instanceof Error ? cause.message : 'Gagal menyimpan estafet'); }
    finally { locked.current = false; setBusy(false); }
  };
  const names = new Map([...relay.rosters.home, ...relay.rosters.away].map((player) => [player.id, player.name]));
  const kindOf = (segment: number) => relay.state.configuration.segments?.[segment - 1];
  /** " · Ganda Putri", or nothing for a relay that does not set kinds. */
  const kindText = (segment: number) => {
    const kind = kindOf(segment);
    return kind ? ` · ${rubberKindLabel(kind.discipline, kind.gender)}` : '';
  };
  // A point can be taken back down to where the running segment started, no further.
  const before = relay.state.segments.at(-2);
  const running = relay.state.segments.length;
  const takeBack = (side: 'HOME' | 'AWAY') => void send({ type: 'CORRECT_SCORE', segmentNumber: running, homeScore: relay.homeScore - (side === 'HOME' ? 1 : 0), awayScore: relay.awayScore - (side === 'AWAY' ? 1 : 0) }, 'Batalkan poin');
  /** The last target ends the match for good, so that one point is asked about first. */
  const point = (side: 'HOME' | 'AWAY') => {
    const score = (side === 'HOME' ? relay.homeScore : relay.awayScore) + 1;
    if (score === relay.state.configuration.checkpoints.at(-1) && !window.confirm(`Poin ini mengakhiri pertandingan: ${side === 'HOME' ? home : away} menang. Lanjutkan?`)) return;
    void send({ type: 'POINT', side });
  };
  return <Card><CardHeader><CardTitle>Estafet — skor kumulatif</CardTitle><p>{matchStatusLabel[match.status]}{match.resultType ? ` · ${resultTypeLabel[match.resultType]}` : ''}</p></CardHeader><CardContent className="space-y-5">
    <div className="grid grid-cols-2 gap-4 text-center"><div><p>{home}</p><strong className="text-5xl" data-testid="relay-home-score">{relay.homeScore}</strong></div><div><p>{away}</p><strong className="text-5xl" data-testid="relay-away-score">{relay.awayScore}</strong></div></div>
    <p>Checkpoint: {relay.state.configuration.checkpoints.join(' → ')}</p>
    {relay.activeSegment !== null && <p>Segmen {relay.activeSegment}{kindText(relay.activeSegment)} · Target {relay.checkpoint}{relay.canStartSegment ? ' · Menunggu susunan pemain' : ''}</p>}
    {match.winnerTeamId && <p className="font-bold">Pemenang: {match.winnerTeamId === match.homeTeamId ? home : away}</p>}
    <ol className="space-y-3">{relay.state.segments.map((segment) => <li key={segment.segmentNumber} className="rounded border p-3"><p className="font-semibold">Segmen {segment.segmentNumber}{kindText(segment.segmentNumber)} · Target {relay.state.configuration.checkpoints[segment.segmentNumber - 1]} · {segment.homeScore}–{segment.awayScore}</p><p>{home}: {segment.homeLineup.map((id) => names.get(id) ?? 'Pemain').join(' / ')}</p><p>{away}: {segment.awayLineup.map((id) => names.get(id) ?? 'Pemain').join(' / ')}</p></li>)}</ol>
    {failure && <p role="alert">{failure}</p>}
    {onCommand && <>
      {relay.canStartSegment && <RelayLineup key={relay.activeSegment} kind={kindOf(relay.activeSegment ?? 1)} home={home} away={away} rosters={relay.rosters} disabled={disabled} send={send} />}
      {relay.canScore && <div className="grid grid-cols-2 gap-3"><Button disabled={disabled} className="h-auto min-h-20 whitespace-normal py-2 text-xl" onClick={() => point('HOME')}>+1 {home}</Button><Button disabled={disabled} className="h-auto min-h-20 whitespace-normal py-2 text-xl" onClick={() => point('AWAY')}>+1 {away}</Button></div>}
      {relay.canCorrect && <div className="grid grid-cols-2 gap-3"><Button variant="outline" className="h-auto min-h-12 whitespace-normal py-2" disabled={disabled || relay.homeScore <= (before?.homeScore ?? 0)} onClick={() => takeBack('HOME')}><Undo2 aria-hidden="true" className="size-4 shrink-0" />Batalkan poin {home}</Button><Button variant="outline" className="h-auto min-h-12 whitespace-normal py-2" disabled={disabled || relay.awayScore <= (before?.awayScore ?? 0)} onClick={() => takeBack('AWAY')}><Undo2 aria-hidden="true" className="size-4 shrink-0" />Batalkan poin {away}</Button></div>}
      {relay.canCorrect && <RelayCorrection key={match.revision} segmentNumber={relay.state.segments.length} homeScore={relay.homeScore} awayScore={relay.awayScore} disabled={disabled} send={send} />}
      {relay.state.status === 'READY' && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${home} tidak hadir?`)) void send({ type: 'WALKOVER', side: 'HOME' }); }}>Walkover {home}</Button><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${away} tidak hadir?`)) void send({ type: 'WALKOVER', side: 'AWAY' }); }}>Walkover {away}</Button></div>}
      {relay.state.status === 'IN_PROGRESS' && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${home} mundur?`)) void send({ type: 'RETIRE', side: 'HOME' }); }}>Mundur {home}</Button><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${away} mundur?`)) void send({ type: 'RETIRE', side: 'AWAY' }); }}>Mundur {away}</Button></div>}
    </>}
  </CardContent></Card>;
}
function RelayLineup({ kind, home, away, rosters, disabled, send }: { kind?: NonNullable<NonNullable<MatchSummary['relay']>['state']['configuration']['segments']>[number] | undefined; home: string; away: string; rosters: NonNullable<MatchSummary['relay']>['rosters']; disabled: boolean; send: Send }) {
  const size = kind?.discipline === 'SINGLES' ? 1 : 2;
  const blank = Array.from({ length: size }, () => '');
  const [homeIds, setHomeIds] = useState(blank);
  const [awayIds, setAwayIds] = useState(blank);
  const sides = [
    { team: home, members: rosters.home, ids: homeIds, set: setHomeIds },
    { team: away, members: rosters.away, ids: awayIds, set: setAwayIds },
  ];
  const place = (index: number) => kind?.gender === 'MIXED' ? (index === 0 ? 'putra' : 'putri') : `pemain ${index + 1}`;
  const short = sides.some((side) => side.ids.some((_, index) => {
    const required = requiredGender(kind?.gender, index);
    return required !== null && !side.members.some((member) => member.gender === required);
  }));
  return <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void send({ type: 'START_SEGMENT', homeLineup: homeIds, awayLineup: awayIds }); }}><h3 className="font-semibold">Susunan pemain segmen berikutnya</h3><div className="grid gap-3 sm:grid-cols-2">{sides.flatMap((side, sideIndex) => side.ids.map((id, index) => <Field key={`${sideIndex}-${index}`} label={`${side.team} ${place(index)}`}><select required disabled={disabled} className={selectClassName} value={id} onChange={(event) => side.set(side.ids.map((value, i) => i === index ? event.target.value : value))}><option value="">Pilih pemain</option><LineupOptions members={side.members} required={requiredGender(kind?.gender, index)} selected={id} taken={side.ids} /></select></Field>))}</div>{short && <p className="text-sm text-amber-800">Belum ada pemain yang cocok untuk segmen ini. Minta panitia melengkapi jenis kelamin di data skuad.</p>}<Button disabled={disabled}>Mulai segmen</Button></form>;
}
function RelayCorrection({ segmentNumber, homeScore, awayScore, disabled, send }: { segmentNumber: number; homeScore: number; awayScore: number; disabled: boolean; send: Send }) {
  const [home, setHome] = useState(String(homeScore)); const [away, setAway] = useState(String(awayScore)); const [reason, setReason] = useState('');
  return <details><summary className="cursor-pointer font-semibold">Koreksi segmen terakhir</summary><form className="mt-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); void send({ type: 'CORRECT_SCORE', segmentNumber, homeScore: Number(home), awayScore: Number(away) }, reason); }}><Field label="Skor kumulatif kandang"><Input type="number" min="0" required value={home} onChange={(event) => setHome(event.target.value)} /></Field><Field label="Skor kumulatif tamu"><Input type="number" min="0" required value={away} onChange={(event) => setAway(event.target.value)} /></Field><Field label="Alasan koreksi"><Input required value={reason} onChange={(event) => setReason(event.target.value)} /></Field><Button disabled={disabled}>Simpan koreksi estafet</Button></form></details>;
}
