"use client";

import type { ScorerMatch, ServiceState } from "@tournament/contracts";
import { CheckCircle2, Minus, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Shuttlecock } from "@/components/public/court-art";
import { gameStatus, serveFromRight, type GameStatus } from "@/lib/scorer/game-status";
import type { Side } from "@/lib/scorer/local-rules";
import { chooseService } from "@/lib/scorer/service";
import { cn } from "@/lib/utils";

/** A second tap on the same card this soon is a bounce of the finger, not another rally. */
export const DOUBLE_TAP_GUARD_MS = 180;

const CARD_HEIGHT = "h-[clamp(13rem,48dvh,26rem)]";

/** Both cards look alike; the one that just won a point turns green. */
const CARD = {
  idle: "border-slate-200 bg-white text-slate-900",
  scored: "border-brand-700 bg-brand-700 text-white shadow-xl shadow-brand-900/30 ring-4 ring-brand-300",
};

/** A short buzz on each point, where the phone can (Android); silently nothing elsewhere. */
function buzz() {
  try {
    navigator.vibrate?.(12);
  } catch {
    // Haptics are a nicety.
  }
}

/** The service box the server stands in, seen from behind the server (net at the top). */
function ServiceBox({ right }: { right: boolean }) {
  return (
    <svg viewBox="0 0 28 34" className="h-9 w-7 shrink-0" role="img" aria-label={right ? "Servis dari kotak kanan" : "Servis dari kotak kiri"}>
      <rect x="1" y="1" width="26" height="32" rx="2" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.55" />
      <line x1="14" y1="1" x2="14" y2="33" stroke="currentColor" strokeWidth="2" opacity="0.55" />
      <rect x={right ? 15.5 : 2.5} y="3" width="10" height="29" rx="1" fill="currentColor" />
      <line x1="0" y1="1" x2="28" y2="1" stroke="currentColor" strokeWidth="3.5" />
    </svg>
  );
}

interface SideInfo {
  side: Side;
  label: string;
  players: string[];
  score: number;
}

function ScoreCard({
  info,
  scored,
  serveRight,
  badge,
  dimmed,
  disabled,
  trackedServer,
  onTap,
}: {
  info: SideInfo;
  /** This side won the last rally. */
  scored: boolean;
  /** The service box when this side serves; null otherwise. */
  serveRight: boolean | null;
  badge: "GP" | "MP" | null;
  dimmed: boolean;
  disabled: boolean;
  /** The player serving, when service is tracked by player. */
  trackedServer: number | null;
  onTap: () => void;
}) {
  // "+1" floats up from a card each time its score goes up, but not when it first appears.
  const previous = useRef(info.score);
  const [flash, setFlash] = useState<number | null>(null);
  useEffect(() => {
    if (info.score <= previous.current) {
      previous.current = info.score;
      return;
    }
    previous.current = info.score;
    setFlash(info.score);
    const timer = setTimeout(() => setFlash(null), 750);
    return () => clearTimeout(timer);
  }, [info.score]);

  return (
    <button
      type="button"
      aria-label={`Poin untuk ${info.label}`}
      data-side={info.side}
      data-scored={scored}
      disabled={disabled}
      onClick={onTap}
      className={cn(
        "relative flex w-full min-w-0 select-none flex-col items-center justify-between overflow-hidden rounded-3xl border-2 px-3 py-4 text-center",
        "transition-[background-color,border-color,box-shadow,transform,opacity] duration-200 active:scale-[0.97] motion-reduce:transition-none",
        "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed",
        CARD_HEIGHT,
        scored ? CARD.scored : CARD.idle,
        badge && "motion-safe:animate-ring-pulse",
        dimmed && "opacity-60",
      )}
    >
      <span className="flex w-full flex-col gap-0.5 text-base font-bold leading-tight sm:text-xl">
        {info.players.map((name, index) => (
          <span key={index} className="flex items-center justify-center gap-1.5 break-words">
            {name}
            {trackedServer === index ? <Shuttlecock className={cn("size-4 shrink-0 sm:size-5", scored ? "text-amber-300" : "text-amber-500")} /> : null}
          </span>
        ))}
      </span>
      <span key={`score-${info.score}`} className="text-[5.5rem] font-black leading-none tracking-tight tabular-nums motion-safe:animate-score-bump sm:text-9xl">
        {info.score}
      </span>
      <span className="flex min-h-9 w-full items-center justify-between gap-2">
        {serveRight !== null ? <ServiceBox right={serveRight} /> : <span />}
        {badge ? (
          <span className={cn("rounded-full px-3 py-1 text-sm font-black tracking-wide", badge === "MP" ? "bg-red-600 text-white" : "bg-amber-300 text-slate-950")}>{badge}</span>
        ) : (
          <span />
        )}
      </span>
      {flash !== null ? (
        <span key={`flash-${flash}`} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/3 text-3xl font-black motion-safe:animate-plus-one">
          +1
        </span>
      ) : null}
    </button>
  );
}

/** Choosing who serves first: tap the server, then (in doubles) the receiver. */
function PickCard({
  info,
  step,
  picked,
  selectable,
  onPick,
}: {
  info: SideInfo;
  step: "server" | "receiver";
  /** The server already chosen on this card. */
  picked: number | null;
  selectable: boolean;
  onPick: (index: number) => void;
}) {
  return (
    <div data-side={info.side} className={cn("flex min-w-0 flex-col justify-center gap-3 rounded-3xl border-2 p-3", CARD_HEIGHT, CARD.idle)}>
      {info.players.map((name, index) => (
        <button
          key={index}
          type="button"
          aria-label={`${step === "server" ? "Servis" : "Penerima"} ${name}`}
          disabled={!selectable}
          onClick={() => onPick(index)}
          className={cn(
            "flex min-h-16 w-full items-center justify-center gap-2 break-words rounded-2xl border-2 px-2 text-base font-bold active:scale-[0.97] disabled:opacity-50 sm:text-xl",
            picked === index ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-slate-50",
          )}
        >
          {name}
          {picked === index ? <Shuttlecock className="size-5 shrink-0 text-amber-300" /> : null}
        </button>
      ))}
    </div>
  );
}

export function LiveSet({
  match,
  setNumber,
  canUndo,
  lastPoint,
  onPoint,
  onMinus,
  onUndo,
  onConfirm,
  onService,
}: {
  match: ScorerMatch;
  setNumber: number;
  canUndo: boolean;
  /** Who won the last rally, once there is one. */
  lastPoint: Side | null;
  onPoint: (side: Side) => void;
  /** Takes one point off a side — for a point given to the wrong side. */
  onMinus: (side: Side) => void;
  onUndo: () => void;
  onConfirm: () => void;
  onService: (serviceState: ServiceState) => void;
}) {
  const set = match.sets.find((candidate) => candidate.setNumber === setNumber)!;
  const home = match.context.homeTeam?.displayName ?? "Kandang";
  const away = match.context.awayTeam?.displayName ?? "Tamu";
  const players = match.context.players;
  const canTrackService = Boolean(players?.home.length && players?.away.length);
  const info: Record<Side, SideInfo> = {
    HOME: { side: "HOME", label: home, players: players?.home.length ? players.home : [home], score: set.homeScore },
    AWAY: { side: "AWAY", label: away, players: players?.away.length ? players.away : [away], score: set.awayScore },
  };
  const order: Side[] = ["HOME", "AWAY"];

  const status: GameStatus = gameStatus(match, setNumber, set.homeScore, set.awayScore);
  const won = status.won;

  // Who serves: the tracked server, else whoever won the last rally (rally-point scoring).
  const serving: Side | null = set.serviceState?.side ?? lastPoint;

  // Choosing the first server (tracked matches only): required until chosen, or on request.
  const needsService = !set.serviceState && canTrackService;
  const [correcting, setCorrecting] = useState(false);
  const [pickedServer, setPickedServer] = useState<{ side: Side; index: number } | null>(null);
  const picking = (needsService || correcting) && won === null;
  function finishPick(side: Side, server: number, receiver: number) {
    onService(chooseService(side, server as 0 | 1, receiver as 0 | 1, { home: set.homeScore, away: set.awayScore }));
    setPickedServer(null);
    setCorrecting(false);
  }
  function pick(side: Side, index: number) {
    if (pickedServer === null) {
      // A singles player has one opponent: nothing more to ask.
      if (info[side === "HOME" ? "AWAY" : "HOME"].players.length === 1) finishPick(side, index, 0);
      else setPickedServer({ side, index });
      return;
    }
    finishPick(pickedServer.side, pickedServer.index, index);
  }

  const lastTap = useRef<{ side: Side | null; at: number }>({ side: null, at: 0 });
  function tap(side: Side) {
    const now = Date.now();
    if (lastTap.current.side === side && now - lastTap.current.at < DOUBLE_TAP_GUARD_MS) return;
    lastTap.current = { side, at: now };
    buzz();
    onPoint(side);
  }

  return (
    <section aria-label={`Gim ${setNumber}`} className="space-y-3">
      {picking ? (
        <div className="flex items-center justify-between gap-2 rounded-2xl bg-slate-900 px-4 py-3 text-white">
          <p className="font-semibold">{pickedServer === null ? "Ketuk pemain yang servis" : "Ketuk penerima servis"}</p>
          {!needsService ? (
            <button type="button" onClick={() => { setCorrecting(false); setPickedServer(null); }} className="rounded-lg px-2 py-1 text-sm text-slate-300 underline">
              Batal
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:gap-5">
        {order.map((side) =>
          picking ? (
            <PickCard
              key={side}
              info={info[side]}
              step={pickedServer === null ? "server" : "receiver"}
              picked={pickedServer?.side === side ? pickedServer.index : null}
              selectable={pickedServer === null || pickedServer.side !== side}
              onPick={(index) => pick(side, index)}
            />
          ) : (
            <div key={side} className="flex min-w-0 flex-col gap-2">
              <ScoreCard
                info={info[side]}
                scored={lastPoint === side}
                serveRight={serving === side ? serveFromRight(info[side].score) : null}
                badge={status[side === "HOME" ? "home" : "away"]}
                dimmed={won !== null && won !== side}
                disabled={won !== null}
                trackedServer={set.serviceState?.side === side ? set.serviceState.playerIndex : null}
                onTap={() => tap(side)}
              />
              {/* A point given to the wrong side comes off at once, right under its card. */}
              <button
                type="button"
                aria-label={`Kurangi satu poin ${info[side].label}`}
                disabled={info[side].score === 0}
                onClick={() => onMinus(side)}
                className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-white text-lg font-bold text-slate-700 active:scale-[0.97] disabled:opacity-40"
              >
                <Minus aria-hidden="true" className="size-5" />1
              </button>
            </div>
          ),
        )}
      </div>

      {status.deuce ? <p className="text-center text-sm font-black tracking-widest text-amber-700">DEUCE</p> : null}

      {won !== null ? (
        <button
          type="button"
          aria-label="Konfirmasi hasil gim"
          onClick={onConfirm}
          className="flex min-h-16 w-full items-center justify-center gap-3 rounded-2xl bg-brand-700 px-4 text-xl font-black text-white shadow-lg shadow-brand-900/25 active:scale-[0.98] motion-safe:animate-scale-in"
        >
          <CheckCircle2 aria-hidden="true" className="size-7" />
          Gim selesai · {set.homeScore}–{set.awayScore}
        </button>
      ) : null}

      <div className="flex gap-2">
        <button
          type="button"
          aria-label="Batalkan poin terakhir"
          disabled={!canUndo}
          onClick={onUndo}
          className="flex min-h-14 flex-1 items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white text-base font-semibold text-slate-800 active:scale-[0.98] disabled:opacity-40"
        >
          <Undo2 aria-hidden="true" className="size-5" />
          Urungkan poin terakhir
        </button>
        {canTrackService ? (
          <button
            type="button"
            aria-label="Koreksi servis"
            aria-pressed={correcting}
            onClick={() => { setPickedServer(null); setCorrecting((open) => !open); }}
            className="grid min-h-14 w-14 place-items-center rounded-2xl border border-slate-300 bg-white text-brand-800 active:scale-[0.98]"
          >
            <Shuttlecock className="size-6" />
          </button>
        ) : null}
      </div>
    </section>
  );
}
