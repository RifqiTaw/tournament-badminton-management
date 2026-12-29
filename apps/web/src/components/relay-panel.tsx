'use client';

import type { MatchSummary, RelayCommandRequest, RelayServiceState } from '@tournament/contracts';
import { ArrowLeftRight, CheckCircle2, Minus, Undo2 } from 'lucide-react';
import { useRef, useState } from 'react';

import { Field, selectClassName } from '@/components/admin/form-field';
import { LineupOptions, requiredGender } from '@/components/lineup-options';
import { Shuttlecock } from '@/components/public/court-art';
import { courtBoxes, DOUBLE_TAP_GUARD_MS, Net, PickCard, ScoreCard } from '@/components/scorer/live-set';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { matchStatusLabel, resultTypeLabel } from '@/lib/labels';
import { serveFromRight } from '@/lib/scorer/game-status';
import { afterRally, afterTrioRally, chooseService } from '@/lib/scorer/service';
import { lineupSizeOf, rubberKindLabel } from '@/lib/team-tie';
import { cn } from '@/lib/utils';

type Send = (command: RelayCommandRequest['command'], reason?: string) => Promise<void>;
type Relay = NonNullable<MatchSummary['relay']>;
type Kind = NonNullable<Relay['state']['configuration']['segments']>[number];
type Side = 'HOME' | 'AWAY';

/** A little lower than an ordinary match's cards: the segment bar sits above them. */
const CARD_HEIGHT = 'h-[clamp(13rem,42dvh,26rem)]';

/** A short buzz on each point, where the phone can; silently nothing elsewhere. */
function buzz() {
  try {
    navigator.vibrate?.(12);
  } catch {
    // Haptics are a nicety.
  }
}

/**
 * A relay's score and, with `onCommand`, its scoring screen. It works like the screen of
 * an ordinary match: tap a side to give it the point, take one off under its card, and
 * confirm the point that ends the match before it is sent.
 */
export function RelayPanel({ match, home, away, onCommand, pending = false }: {
  match: MatchSummary; home: string; away: string; onCommand?: Send; pending?: boolean;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const locked = useRef(false);
  const lastTap = useRef<{ side: Side | null; at: number }>({ side: null, at: 0 });
  /** The point on its way, shown at once. */
  const [sending, setSending] = useState<{ revision: number; side: Side; service: RelayServiceState | undefined } | null>(null);
  /** The service just before each point tapped here, by segment and score, to give it back on undo. */
  const serviceBefore = useRef(new Map<string, RelayServiceState>());
  const [correcting, setCorrecting] = useState(false);
  const [pickedServer, setPickedServer] = useState<{ side: Side; index: number } | null>(null);
  /** The last point tapped on this screen, so it can be taken back with one tap. */
  const [last, setLast] = useState<{ segment: number; side: Side } | null>(null);
  /** The point that would end the match, held until it is confirmed. */
  const [winning, setWinning] = useState<Side | null>(null);
  const relay = match.relay;
  if (!relay) return null;

  const disabled = pending || busy;
  const send: Send = async (command, reason) => {
    if (!onCommand || locked.current) return;
    locked.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await onCommand(command, reason);
    } catch (cause) {
      setSending(null);
      setFailure(cause instanceof Error ? cause.message : 'Gagal menyimpan estafet');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const { checkpoints } = relay.state.configuration;
  const played = relay.state.segments;
  const running = played.length;
  const before = played.at(-2);
  const names = new Map([...relay.rosters.home, ...relay.rosters.away].map((player) => [player.id, player.name]));
  const named = (ids: readonly string[]) => ids.map((id) => names.get(id) ?? id);
  const levels = new Map([...relay.rosters.home, ...relay.rosters.away].map((player) => [player.id, player.gradeLabel]));
  /** "Budi (B)", for who played a finished segment; the level is left out where nobody filled it in. */
  const leveled = (ids: readonly string[]) => ids.map((id) => `${names.get(id) ?? id}${levels.get(id) ? ` (${levels.get(id)})` : ''}`);
  const kindOf = (segment: number): Kind | undefined => relay.state.configuration.segments?.[segment - 1];
  /** " · Ganda Putri", or nothing for a relay that does not set kinds. */
  const kindText = (segment: number) => {
    const kind = kindOf(segment);
    return kind ? ` · ${rubberKindLabel(kind.discipline, kind.gender)}` : '';
  };

  const inPlay = relay.canScore ? played.at(-1) : undefined;
  const extra = (side: Side) =>
    (winning === side ? 1 : 0) + (sending?.side === side && sending.revision === match.revision ? 1 : 0);
  const score: Record<Side, number> = { HOME: relay.homeScore + extra('HOME'), AWAY: relay.awayScore + extra('AWAY') };
  const floor: Record<Side, number> = { HOME: before?.homeScore ?? 0, AWAY: before?.awayScore ?? 0 };
  const team: Record<Side, string> = { HOME: home, AWAY: away };
  const order: Side[] = flipped ? ['AWAY', 'HOME'] : ['HOME', 'AWAY'];
  // Between segments the last point is the one that reached the target; during one it is
  // whatever was tapped here.
  const segmentDone = !relay.canScore && relay.canCorrect && running > 0 && match.status === 'IN_PROGRESS';
  const undoSide: Side | null = winning
    ?? (segmentDone
      ? score.HOME >= score.AWAY ? 'HOME' : 'AWAY'
      : last?.segment === running && score[last.side] > floor[last.side] ? last.side : null);

  const lineups: Record<Side, readonly string[]> = { HOME: inPlay?.homeLineup ?? [], AWAY: inPlay?.awayLineup ?? [] };
  const pairs = lineups.HOME.length === 2;
  const stored = inPlay?.serviceState ?? null;
  // Three a side have no courts to swap, and serve in turn instead.
  const trio = lineups.HOME.length > 2;
  /** The service once `side` has won the rally now being played. */
  const serviceAfter = (side: Side): RelayServiceState | undefined =>
    !stored ? undefined : trio ? afterTrioRally(stored, side) : afterRally(stored, side, { home: relay.homeScore + (side === 'HOME' ? 1 : 0), away: relay.awayScore + (side === 'AWAY' ? 1 : 0) }, { home: pairs, away: pairs });
  const service = winning
    ? serviceAfter(winning) ?? null
    : sending && sending.revision === match.revision ? sending.service ?? stored : stored;
  const picking = !!inPlay && !!onCommand && !winning && (!stored || correcting);
  // A new segment's server comes from the side that had the service when the last one ended.
  const serverSide: Side | null = correcting ? null : played.at(-2)?.serviceState?.side ?? null;

  function finishPick(side: Side, server: number, receiver: number) {
    setPickedServer(null);
    setCorrecting(false);
    const turns = stored?.turns ?? { home: null, away: null };
    const serviceState: RelayServiceState = trio
      ? { side, playerIndex: server, homeRight: 0, awayRight: 0, turns: { ...turns, [side === 'HOME' ? 'home' : 'away']: server } }
      : chooseService(side, server as 0 | 1, receiver as 0 | 1, { home: relay!.homeScore, away: relay!.awayScore });
    void send({ type: 'SET_SERVICE', serviceState });
  }
  function pick(side: Side, index: number) {
    if (pickedServer !== null) finishPick(pickedServer.side, pickedServer.index, index);
    // Only a pair says who receives.
    else if (!pairs) finishPick(side, index, 0);
    else setPickedServer({ side, index });
  }

  /** Where each of three stands is not tracked: the server in the court the score calls for, the other two in the other. */
  function trioBoxes(people: string[], server: number, serving: number, onLeft: boolean) {
    const live = serveFromRight(serving) ? 'right' : 'left';
    const box = (court: 'right' | 'left') => ({
      court,
      name: court === live ? people[server] ?? null : people.filter((_, index) => index !== server).join(' / '),
      role: court === live ? ('server' as const) : null,
      tracked: true,
    });
    const upper = onLeft ? 'left' : 'right';
    return [box(upper), box(upper === 'left' ? 'right' : 'left')] as [ReturnType<typeof box>, ReturnType<typeof box>];
  }

  function point(side: Side) {
    if (locked.current || winning) return;
    const now = Date.now();
    if (lastTap.current.side === side && now - lastTap.current.at < DOUBLE_TAP_GUARD_MS) return;
    lastTap.current = { side, at: now };
    buzz();
    setLast({ segment: running, side });
    if (stored) serviceBefore.current.set(`${running}:${relay!.homeScore}-${relay!.awayScore}`, stored);
    if (score[side] + 1 === checkpoints.at(-1)) {
      setWinning(side);
      return;
    }
    const next = serviceAfter(side);
    setSending({ revision: match.revision, side, service: next });
    void send({ type: 'POINT', side, ...(next ? { serviceState: next } : {}) });
  }
  function takeBack(side: Side) {
    setLast(null);
    lastTap.current = { side: null, at: 0 };
    if (winning === side) {
      setWinning(null);
      return;
    }
    const homeScore = relay!.homeScore - (side === 'HOME' ? 1 : 0);
    const awayScore = relay!.awayScore - (side === 'AWAY' ? 1 : 0);
    const previous = serviceBefore.current.get(`${running}:${homeScore}-${awayScore}`);
    void send(
      { type: 'CORRECT_SCORE', segmentNumber: running, homeScore, awayScore, ...(previous ? { serviceState: previous } : {}) },
      'Batalkan poin',
    );
  }
  function confirmWin() {
    if (!winning) return;
    const side = winning;
    setWinning(null);
    const next = serviceAfter(side);
    setSending({ revision: match.revision, side, service: next });
    void send({ type: 'POINT', side, ...(next ? { serviceState: next } : {}) });
  }

  const header =
    relay.activeSegment !== null
      ? `Segmen ${relay.activeSegment}${kindText(relay.activeSegment)} · Target ${relay.checkpoint}${relay.canStartSegment ? ' · Menunggu susunan pemain' : ''}`
      : `${matchStatusLabel[match.status]}${match.resultType ? ` · ${resultTypeLabel[match.resultType]}` : ''}`;

  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-slate-900 px-4 py-3 text-white">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 text-sm font-semibold sm:text-base">{header}</p>
          {inPlay && onCommand ? (
            <button type="button" aria-label="Tukar sisi lapangan" aria-pressed={flipped} onClick={() => setFlipped((value) => !value)} className={cn('grid size-10 shrink-0 place-items-center rounded-full border active:scale-95', flipped ? 'border-brand-300 bg-brand-700' : 'border-slate-600')}>
              <ArrowLeftRight aria-hidden="true" className="size-4" />
            </button>
          ) : null}
        </div>
        <ol aria-label="Target segmen" className="mt-2 flex gap-1.5">
          {checkpoints.map((checkpoint, index) => {
            const done = Math.max(score.HOME, score.AWAY) >= checkpoint;
            const now = relay.activeSegment === index + 1;
            return (
              <li key={checkpoint} aria-current={now ? 'step' : undefined} className={cn('flex-1 rounded-full py-0.5 text-center text-xs font-bold tabular-nums', done ? 'bg-brand-600 text-white' : now ? 'bg-white text-slate-900' : 'bg-slate-700 text-slate-300')}>
                {checkpoint}
              </li>
            );
          })}
        </ol>
      </div>

      {inPlay && onCommand && picking ? (
        <div className="flex items-center justify-between gap-2 rounded-2xl bg-slate-900 px-4 py-3 text-white">
          <p className="font-semibold">
            {pickedServer !== null
              ? 'Ketuk penerima servis'
              : serverSide !== null
                ? `Servis di ${team[serverSide]}: ketuk pemain yang servis`
                : 'Ketuk pemain yang servis'}
          </p>
          {stored ? (
            <button type="button" onClick={() => { setCorrecting(false); setPickedServer(null); }} className="rounded-lg px-2 py-1 text-sm text-slate-300 underline">
              Batal
            </button>
          ) : null}
        </div>
      ) : null}

      {inPlay && onCommand ? (
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-y-2">
          {order.flatMap((side, index) => {
            const info = { side, label: team[side], players: named(lineups[side]), score: score[side] };
            const serving = service?.side ?? null;
            const boxes = !service
              ? null
              : !trio
                ? courtBoxes({ side, people: info.players, state: service, serving, servingScore: serving ? score[serving] : 0, onLeft: index === 0 })
                : serving === side ? trioBoxes(info.players, service.playerIndex, score[side], index === 0) : null;
            return [
              index === 1 ? <Net key="net" className={cn(CARD_HEIGHT, 'self-end', !picking && 'mb-14')} /> : null,
              <div key={side} className="flex min-w-0 flex-col gap-2">
                <p className="flex min-h-10 items-center justify-center text-center text-sm font-bold text-slate-800">
                  <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{team[side]}</span>
                </p>
                {picking ? (
                  <PickCard
                    info={info}
                    step={pickedServer === null ? 'server' : 'receiver'}
                    picked={pickedServer?.side === side ? pickedServer.index : null}
                    selectable={!disabled && (pickedServer === null ? serverSide === null || serverSide === side : pickedServer.side !== side)}
                    onPick={(chosen) => pick(side, chosen)}
                    className={CARD_HEIGHT}
                  />
                ) : (
                  <>
                    <ScoreCard
                      plain={!boxes}
                      info={info}
                      boxes={boxes}
                      onLeft={index === 0}
                      scored={last?.side === side && last.segment === running}
                      badge={null}
                      dimmed={winning !== null && winning !== side}
                      disabled={pending || winning !== null}
                      onTap={() => point(side)}
                      className={CARD_HEIGHT}
                      scoreTestId={`relay-${side.toLowerCase()}-score`}
                    />
                    <button
                      type="button"
                      aria-label={`Kurangi satu poin ${team[side]}`}
                      disabled={disabled || (winning !== side && score[side] <= floor[side])}
                      onClick={() => takeBack(side)}
                      className={cn('flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-white text-lg font-bold text-slate-700 active:scale-[0.97] disabled:opacity-40', index === 0 ? 'mr-1.5' : 'ml-1.5')}
                    >
                      <Minus aria-hidden="true" className="size-5" />1
                    </button>
                  </>
                )}
              </div>,
            ];
          })}
        </div>
      ) : (
        <Card className="overflow-hidden rounded-3xl">
          <CardContent className="space-y-2 p-4 sm:p-6">
            {segmentDone && <p className="text-center text-sm font-bold uppercase tracking-wide text-brand-700">Segmen {running} selesai</p>}
            {match.winnerTeamId && <p className="text-center font-bold text-brand-800">Pemenang: {match.winnerTeamId === match.homeTeamId ? home : away}</p>}
            <div className="grid grid-cols-2 gap-4 text-center">
              {(['HOME', 'AWAY'] as Side[]).map((side) => (
                <div key={side} className="min-w-0">
                  <p className="break-words text-sm font-bold text-slate-700 sm:text-base">{team[side]}</p>
                  <p data-testid={`relay-${side.toLowerCase()}-score`} className="text-6xl font-black tabular-nums text-slate-900 sm:text-7xl">{score[side]}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {winning ? (
        <button type="button" aria-label="Konfirmasi hasil pertandingan" disabled={disabled} onClick={confirmWin} className="flex min-h-16 w-full items-center justify-center gap-3 rounded-2xl bg-brand-700 px-4 text-xl font-black text-white shadow-lg shadow-brand-900/25 active:scale-[0.98] motion-safe:animate-scale-in">
          <CheckCircle2 aria-hidden="true" className="size-7 shrink-0" />
          Pertandingan selesai · {score[order[0]!]}–{score[order[1]!]}
        </button>
      ) : null}

      {onCommand && (inPlay || segmentDone) ? (
        <div className="flex gap-2">
        <button type="button" disabled={(disabled && !winning) || undoSide === null} onClick={() => undoSide && takeBack(undoSide)} className="flex min-h-14 flex-1 items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white text-base font-semibold text-slate-800 active:scale-[0.98] disabled:opacity-40">
          <Undo2 aria-hidden="true" className="size-5" />
          Urungkan poin terakhir
        </button>
          {inPlay && stored ? (
            <button type="button" aria-label="Koreksi servis" aria-pressed={correcting} disabled={disabled || winning !== null} onClick={() => { setPickedServer(null); setCorrecting((open) => !open); }} className="grid min-h-14 w-14 place-items-center rounded-2xl border border-slate-300 bg-white text-brand-800 active:scale-[0.98] disabled:opacity-40">
              <Shuttlecock className="size-6" />
            </button>
          ) : null}
        </div>
      ) : null}

      {failure && <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">{failure}</p>}

      {onCommand && relay.canStartSegment && (
        <Card className="overflow-hidden rounded-3xl">
          <CardContent className="p-4 sm:p-6">
            <RelayLineup key={relay.activeSegment} kind={kindOf(relay.activeSegment ?? 1)} home={home} away={away} rosters={relay.rosters} disabled={disabled} send={send} />
          </CardContent>
        </Card>
      )}

      {played.length > 0 && (
        <ol aria-label="Riwayat segmen" className="grid gap-2 md:grid-cols-2">
          {played.map((segment) => (
            <li key={segment.segmentNumber} className="rounded-2xl border border-slate-200 bg-white p-3 text-sm">
              <p className="font-semibold text-slate-900">Segmen {segment.segmentNumber}{kindText(segment.segmentNumber)} · Target {checkpoints[segment.segmentNumber - 1]} · {segment.homeScore}–{segment.awayScore}</p>
              <p className="break-words text-slate-600">{home}: {leveled(segment.homeLineup).join(' / ')}</p>
              <p className="break-words text-slate-600">{away}: {leveled(segment.awayLineup).join(' / ')}</p>
            </li>
          ))}
        </ol>
      )}

      {onCommand && relay.canCorrect && (
        <RelayCorrection key={match.revision} segmentNumber={running} homeScore={relay.homeScore} awayScore={relay.awayScore} disabled={disabled} send={send} />
      )}

      {onCommand && (relay.state.status === 'READY' || relay.state.status === 'IN_PROGRESS') && (
        <Card className="overflow-hidden rounded-3xl">
          <CardHeader className="p-4 pb-2 sm:p-6 sm:pb-3">
            <CardTitle className="text-base">Hasil pertandingan</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 p-4 pt-0 sm:p-6 sm:pt-0">
            {relay.state.status === 'READY' ? (
              <SideOutcome label="Catat walkover" title="Konfirmasi walkover" description="Pilih tim yang kalah walkover (tidak hadir)." home={home} away={away} disabled={disabled} onConfirm={(side) => void send({ type: 'WALKOVER', side })} />
            ) : (
              <SideOutcome label="Catat mundur" title="Konfirmasi mundur (retired)" description="Pilih tim yang mundur." home={home} away={away} disabled={disabled} onConfirm={(side) => void send({ type: 'RETIRE', side })} />
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function SideOutcome({ label, title, description, home, away, disabled, onConfirm }: { label: string; title: string; description: string; home: string; away: string; disabled: boolean; onConfirm: (side: Side) => void }) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<Side | null>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (next) setSide(null); }}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-auto min-h-12 whitespace-normal rounded-xl" disabled={disabled}>{label}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          {([['HOME', home], ['AWAY', away]] as const).map(([value, name]) => (
            <Button key={value} variant={side === value ? 'default' : 'outline'} aria-pressed={side === value} className="h-auto min-h-12 whitespace-normal" onClick={() => setSide(value)}>{name}</Button>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Batal</Button>
          <Button variant="destructive" disabled={disabled || side === null} onClick={() => { setOpen(false); if (side) onConfirm(side); }}>Konfirmasi hasil</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RelayLineup({ kind, home, away, rosters, disabled, send }: { kind?: Kind | undefined; home: string; away: string; rosters: Relay['rosters']; disabled: boolean; send: Send }) {
  const size = lineupSizeOf(kind?.discipline);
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
  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void send({ type: 'START_SEGMENT', homeLineup: homeIds, awayLineup: awayIds }); }}>
      <h3 className="font-semibold">Susunan pemain segmen berikutnya</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        {sides.map((side, sideIndex) => (
          <div key={sideIndex} className="space-y-3 rounded-2xl bg-slate-50 p-3">
            {side.ids.map((id, index) => (
              <Field key={index} label={`${side.team} ${place(index)}`}>
                <select required disabled={disabled} className={cn(selectClassName, 'h-12 text-base')} value={id} onChange={(event) => side.set(side.ids.map((value, i) => i === index ? event.target.value : value))}>
                  <option value="">Pilih pemain</option>
                  <LineupOptions members={side.members} required={requiredGender(kind?.gender, index)} selected={id} taken={side.ids} />
                </select>
              </Field>
            ))}
          </div>
        ))}
      </div>
      {short && <p className="text-sm text-amber-800">Belum ada pemain yang cocok untuk segmen ini. Minta panitia melengkapi jenis kelamin di data skuad.</p>}
      <Button size="lg" className="min-h-14 w-full rounded-2xl text-lg font-bold" disabled={disabled}>Mulai segmen</Button>
    </form>
  );
}

function RelayCorrection({ segmentNumber, homeScore, awayScore, disabled, send }: { segmentNumber: number; homeScore: number; awayScore: number; disabled: boolean; send: Send }) {
  const [homeValue, setHomeValue] = useState(String(homeScore));
  const [awayValue, setAwayValue] = useState(String(awayScore));
  const [reason, setReason] = useState('');
  return (
    <details className="rounded-2xl border border-slate-200 bg-white p-3">
      <summary className="cursor-pointer text-sm font-semibold">Koreksi segmen terakhir</summary>
      <form className="mt-3 space-y-3" onSubmit={(event) => { event.preventDefault(); void send({ type: 'CORRECT_SCORE', segmentNumber, homeScore: Number(homeValue), awayScore: Number(awayValue) }, reason); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Skor kumulatif kandang"><Input type="number" min={0} required value={homeValue} onChange={(event) => setHomeValue(event.target.value)} /></Field>
          <Field label="Skor kumulatif tamu"><Input type="number" min={0} required value={awayValue} onChange={(event) => setAwayValue(event.target.value)} /></Field>
        </div>
        <Field label="Alasan koreksi"><Input required value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        <Button disabled={disabled}>Simpan koreksi estafet</Button>
      </form>
    </details>
  );
}
