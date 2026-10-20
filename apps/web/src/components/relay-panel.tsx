'use client';

import type { MatchSummary, RelayCommandRequest } from '@tournament/contracts';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, selectClassName } from '@/components/admin/form-field';
import { matchStatusLabel, resultTypeLabel } from '@/lib/labels';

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
  return <Card><CardHeader><CardTitle>Estafet — skor kumulatif</CardTitle><p>{matchStatusLabel[match.status]}{match.resultType ? ` · ${resultTypeLabel[match.resultType]}` : ''}</p></CardHeader><CardContent className="space-y-5">
    <div className="grid grid-cols-2 gap-4 text-center"><div><p>{home}</p><strong className="text-5xl" data-testid="relay-home-score">{relay.homeScore}</strong></div><div><p>{away}</p><strong className="text-5xl" data-testid="relay-away-score">{relay.awayScore}</strong></div></div>
    <p>Checkpoint: {relay.state.configuration.checkpoints.join(' → ')}</p>
    {relay.activeSegment !== null && <p>Segmen {relay.activeSegment} · Target {relay.checkpoint}{relay.canStartSegment ? ' · Menunggu susunan pemain' : ''}</p>}
    {match.winnerTeamId && <p className="font-bold">Pemenang: {match.winnerTeamId === match.homeTeamId ? home : away}</p>}
    <ol className="space-y-3">{relay.state.segments.map((segment) => <li key={segment.segmentNumber} className="rounded border p-3"><p className="font-semibold">Segmen {segment.segmentNumber} · Target {relay.state.configuration.checkpoints[segment.segmentNumber - 1]} · {segment.homeScore}–{segment.awayScore}</p><p>{home}: {segment.homeLineup.map((id) => names.get(id) ?? 'Pemain').join(' / ')}</p><p>{away}: {segment.awayLineup.map((id) => names.get(id) ?? 'Pemain').join(' / ')}</p></li>)}</ol>
    {failure && <p role="alert">{failure}</p>}
    {onCommand && <>
      {relay.canStartSegment && <RelayLineup key={relay.activeSegment} home={home} away={away} rosters={relay.rosters} disabled={disabled} send={send} />}
      {relay.canScore && <div className="grid grid-cols-2 gap-3"><Button disabled={disabled} className="h-20 text-xl" onClick={() => void send({ type: 'POINT', side: 'HOME' })}>+1 {home}</Button><Button disabled={disabled} className="h-20 text-xl" onClick={() => void send({ type: 'POINT', side: 'AWAY' })}>+1 {away}</Button></div>}
      {relay.canCorrect && <RelayCorrection key={match.revision} segmentNumber={relay.state.segments.length} homeScore={relay.homeScore} awayScore={relay.awayScore} disabled={disabled} send={send} />}
      {relay.state.status === 'READY' && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${home} tidak hadir?`)) void send({ type: 'WALKOVER', side: 'HOME' }); }}>Walkover {home}</Button><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${away} tidak hadir?`)) void send({ type: 'WALKOVER', side: 'AWAY' }); }}>Walkover {away}</Button></div>}
      {relay.state.status === 'IN_PROGRESS' && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${home} mundur?`)) void send({ type: 'RETIRE', side: 'HOME' }); }}>Mundur {home}</Button><Button variant="outline" disabled={disabled} onClick={() => { if (window.confirm(`${away} mundur?`)) void send({ type: 'RETIRE', side: 'AWAY' }); }}>Mundur {away}</Button></div>}
    </>}
  </CardContent></Card>;
}
function RelayLineup({ home, away, rosters, disabled, send }: { home: string; away: string; rosters: NonNullable<MatchSummary['relay']>['rosters']; disabled: boolean; send: Send }) {
  const [ids, setIds] = useState(['', '', '', '']);
  return <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void send({ type: 'START_SEGMENT', homeLineup: ids.slice(0, 2), awayLineup: ids.slice(2) }); }}><h3 className="font-semibold">Susunan pemain segmen berikutnya</h3><div className="grid gap-3 sm:grid-cols-2">{ids.map((id, index) => <Field key={index} label={`${index < 2 ? home : away} pemain ${index % 2 + 1}`}><select required disabled={disabled} className={selectClassName} value={id} onChange={(event) => setIds(ids.map((value, i) => i === index ? event.target.value : value))}><option value="">Pilih pemain</option>{(index < 2 ? rosters.home : rosters.away).map((player) => <option key={player.id} value={player.id}>{player.name}</option>)}</select></Field>)}</div><Button disabled={disabled}>Mulai segmen</Button></form>;
}
function RelayCorrection({ segmentNumber, homeScore, awayScore, disabled, send }: { segmentNumber: number; homeScore: number; awayScore: number; disabled: boolean; send: Send }) {
  const [home, setHome] = useState(String(homeScore)); const [away, setAway] = useState(String(awayScore)); const [reason, setReason] = useState('');
  return <details><summary className="cursor-pointer font-semibold">Koreksi segmen terakhir</summary><form className="mt-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); void send({ type: 'CORRECT_SCORE', segmentNumber, homeScore: Number(home), awayScore: Number(away) }, reason); }}><Field label="Skor kumulatif kandang"><Input type="number" min="0" required value={home} onChange={(event) => setHome(event.target.value)} /></Field><Field label="Skor kumulatif tamu"><Input type="number" min="0" required value={away} onChange={(event) => setAway(event.target.value)} /></Field><Field label="Alasan koreksi"><Input required value={reason} onChange={(event) => setReason(event.target.value)} /></Field><Button disabled={disabled}>Simpan koreksi estafet</Button></form></details>;
}
