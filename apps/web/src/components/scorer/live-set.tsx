"use client";

import type { ScorerMatch, ServiceState } from "@tournament/contracts";
import { CheckCircle2, Minus, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Shuttlecock } from "@/components/public/court-art";
import { ServeScript, serveText } from "@/components/scorer/intro-script";
import { IntervalPopup } from "@/components/scorer/interval-popup";
import { RestCountdown } from "@/components/scorer/rest-countdown";
import { atInterval, INTERVAL_SECONDS, isDecidingGame } from "@/lib/scorer/ends";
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

interface SideInfo {
  side: Side;
  label: string;
  players: string[];
  score: number;
}

type Court = "right" | "left";

/** The two service courts of a side, upper box first; null while who stands where is not known. */
export function courtBoxes({ side, people, state, serving, servingScore, onLeft }: {
  side: Side;
  people: string[];
  state: ServiceState | null | undefined;
  serving: Side | null;
  /** The serving side's points: even serves from the right court. */
  servingScore: number;
  onLeft: boolean;
}): [Box, Box] | null {
  // Server and receiver stand in the court of the same name.
  const live: Court | null = serving === null ? null : serveFromRight(servingScore) ? "right" : "left";
  const at: Record<Court, string | null> = { right: null, left: null };
  if (people.length === 2 && state) {
    const right = side === "HOME" ? state.homeRight : state.awayRight;
    at.right = people[right] ?? null;
    at.left = people[1 - right] ?? null;
  } else if (people.length === 1 && live !== null) {
    // Singles (or a side known only by its name): it plays from the court in use.
    at[live] = people[0]!;
  } else {
    return null;
  }
  const box = (court: Court): Box => ({
    court,
    name: at[court],
    role: live !== court || serving === null ? null : serving === side ? "server" : "receiver",
    tracked: state?.side === side,
  });
  const upper: Court = onLeft ? "left" : "right";
  return [box(upper), box(upper === "left" ? "right" : "left")];
}

/**
 * One half of the court, as the referee sees it from the chair: net in the middle of the
 * screen. The half on the screen's left faces right, so its players' right service court is
 * the lower box; on the screen's right half it is the upper box.
 */
interface Box {
  court: Court;
  /** Who stands in this service court, when it is known. */
  name: string | null;
  role: "server" | "receiver" | null;
  /** The serving player is tracked and stands here. */
  tracked: boolean;
}

/** Court surface and lines, drawn as cells over a line-coloured background (the gaps are the lines). */
const SURFACE = "bg-brand-800 group-data-[scored=true]:bg-brand-600";

export function ScoreCard({
  info,
  boxes,
  onLeft,
  scored,
  badge,
  dimmed,
  disabled,
  onTap,
  plain = false,
  className,
  scoreTestId,
}: {
  info: SideInfo;
  /** Upper box first. Null when where the players stand is not known yet. */
  boxes: [Box, Box] | null;
  /** This half is on the left of the screen (its back line on the left, the net on its right). */
  onLeft: boolean;
  /** This side won the last rally. */
  scored: boolean;
  badge: "GP" | "MP" | null;
  dimmed: boolean;
  disabled: boolean;
  onTap: () => void;
  /**
   * No service is tracked (a relay): one player to a court, without "kanan/kiri", and the
   * team's name in its place in the upper court.
   */
  plain?: boolean;
  className?: string;
  scoreTestId?: string;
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

  // Half a doubles court, to scale-ish: back tramline, the service courts, then the front
  // zone up to the net; side tramlines above and below. Mirrored for the right half.
  const columns = onLeft ? "grid-cols-[10%_minmax(0,1fr)_28%]" : "grid-cols-[28%_minmax(0,1fr)_10%]";
  const serviceColumn = "col-start-2";
  const backColumn = onLeft ? "col-start-1" : "col-start-3";
  const frontColumn = onLeft ? "col-start-3" : "col-start-1";
  const cell = (box: Box | null) =>
    cn(
      "relative flex min-h-0 min-w-0 flex-col overflow-hidden px-1 text-[clamp(0.7rem,3.1vw,1rem)] font-bold leading-tight text-white",
      box?.role === "server" ? "bg-red-500 text-white" : SURFACE,
      box?.role === "receiver" && "outline-2 -outline-offset-4 outline-dashed outline-white/70",
    );
  const [upper, lower] = boxes ?? [null, null];
  /**
   * What a service court shows, kept at its outer end (away from the score on the centre
   * line, which would cover it): the player's name and, with it, which court this is from
   * the players' own point of view. The upper box stacks name over label, the lower box
   * label over name, so both stay clear of the score.
   */
  const stack = (court: Court, edge: "top" | "bottom", box: Box | null, text: string | null) => {
    const label = plain ? (
      edge === "top" ? (
        <span className="line-clamp-2 max-w-full rounded bg-black/25 px-1 text-[clamp(0.55rem,2.4vw,0.8rem)] font-extrabold uppercase leading-4 [overflow-wrap:anywhere] sm:px-2">
          {info.label}
        </span>
      ) : null
    ) : (
      <span
        className={cn(
          "rounded px-1 text-[clamp(0.5rem,2.2vw,0.65rem)] font-extrabold uppercase leading-4 tracking-wide",
          box?.role === "server" ? "bg-black/25 text-white" : "bg-white/15 text-white/80",
        )}
      >
        {court === "right" ? "kanan" : "kiri"}
      </span>
    );
    const who = (text ?? box?.name) ? (
      <span className="flex max-w-full items-center justify-center gap-1">
        <span title={text ?? box?.name ?? undefined} className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]">{text ?? box?.name}</span>
        {box?.role === "server" ? (
          <span role="img" aria-label={box.court === "right" ? "Servis dari kotak kanan" : "Servis dari kotak kiri"} className="shrink-0">
            <Shuttlecock className="size-3.5 text-amber-200 sm:size-4" />
          </span>
        ) : null}
      </span>
    ) : null;
    return (
      <span className={cn("flex min-w-0 max-w-full flex-col items-center gap-0.5 py-1 text-center", edge === "bottom" && "mt-auto")}>
        {edge === "bottom" ? label : who}
        {edge === "bottom" ? who : label}
      </span>
    );
  };
  const upperCourt = upper?.court ?? (onLeft ? "left" : "right");
  const lowerCourt = lower?.court ?? (onLeft ? "right" : "left");

  return (
    <button
      type="button"
      aria-label={`Poin untuk ${info.label}`}
      data-side={info.side}
      data-scored={scored}
      disabled={disabled}
      onClick={onTap}
      className={cn(
        "group relative grid w-full min-w-0 select-none grid-rows-[7%_minmax(0,1fr)_minmax(0,1fr)_7%] gap-[2px] overflow-hidden border-2 p-0 text-left",
        columns,
        onLeft ? "rounded-l-2xl" : "rounded-r-2xl",
        "transition-[background-color,border-color,transform,opacity] duration-200 active:scale-[0.98] motion-reduce:transition-none",
        "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-500 disabled:cursor-not-allowed",
        CARD_HEIGHT,
        className,
        scored ? "border-brand-300 bg-white/80 shadow-xl shadow-brand-900/30" : "border-white/60 bg-white/70",
        dimmed && "opacity-60",
      )}
    >
      {/* Side tramlines and the back tramline. */}
      <span aria-hidden="true" className={cn("col-span-3 col-start-1 row-start-1", SURFACE)} />
      <span aria-hidden="true" className={cn("col-span-3 col-start-1 row-start-4", SURFACE)} />
      <span aria-hidden="true" className={cn("row-span-2 row-start-2", backColumn, SURFACE)} />
      {/* The front zone, up to the net: no centre line there. */}
      <span aria-hidden="true" className={cn("row-span-2 row-start-2", frontColumn, SURFACE)} />
      {/* The two service courts, who stands where. */}
      <span data-court={plain ? undefined : upperCourt} data-role={upper?.role ?? undefined} className={cn("row-start-2", serviceColumn, cell(upper))}>
        {stack(upperCourt, "top", upper, plain ? info.players[0] ?? null : boxes ? null : info.players.join(" / "))}
      </span>
      <span data-court={plain ? undefined : lowerCourt} data-role={lower?.role ?? undefined} className={cn("row-start-3", serviceColumn, cell(lower))}>
        {stack(lowerCourt, "bottom", lower, plain ? info.players.slice(1).join(" / ") || null : null)}
      </span>

      {/* A soft wash, darker at the back line and lighter towards the net, so the flat colour has some depth. */}
      <span aria-hidden="true" className={cn("pointer-events-none absolute inset-0 from-black/20 to-white/10", onLeft ? "bg-gradient-to-r" : "bg-gradient-to-l")} />

      {/* The score sits on the centre line, between the two service courts. */}
      <span className={cn("pointer-events-none absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1", onLeft ? "left-[51%]" : "left-[49%]")}>
        <span
          key={`score-${info.score}`}
          data-testid={scoreTestId}
          className={cn(
            "min-w-[2.2ch] rounded-2xl border-2 px-2 text-center text-5xl font-black leading-tight tabular-nums shadow-lg motion-safe:animate-score-bump sm:text-7xl",
            scored ? "border-white bg-brand-900 text-white" : "border-white bg-brand-950 text-white",
          )}
        >
          {info.score}
        </span>
        {badge ? (
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-black tracking-wide shadow", badge === "MP" ? "bg-red-600 text-white" : "bg-amber-300 text-slate-950", "motion-safe:animate-ring-pulse")}>{badge}</span>
        ) : null}
      </span>
      {flash !== null ? (
        <span key={`flash-${flash}`} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[18%] text-center text-3xl font-black text-white motion-safe:animate-plus-one">
          +1
        </span>
      ) : null}
    </button>
  );
}

/** The net between the two halves, as high as the cards. */
export function Net({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative w-2.5 border-y-2 border-slate-300 bg-white [background-image:repeating-linear-gradient(0deg,#94a3b8_0_1px,transparent_1px_5px)]", CARD_HEIGHT, className)}>
      <span className="absolute -top-1 left-1/2 size-2 -translate-x-1/2 rounded-full bg-slate-500" />
      <span className="absolute -bottom-1 left-1/2 size-2 -translate-x-1/2 rounded-full bg-slate-500" />
    </span>
  );
}

/** Choosing who serves first: tap the server, then (in doubles) the receiver. */
export function PickCard({
  info,
  step,
  picked,
  selectable,
  onPick,
  className,
}: {
  className?: string;
  info: SideInfo;
  step: "server" | "receiver";
  /** The server already chosen on this card. */
  picked: number | null;
  selectable: boolean;
  onPick: (index: number) => void;
}) {
  return (
    <div data-side={info.side} className={cn("flex min-w-0 flex-col justify-center gap-3 rounded-3xl border-2 p-3", CARD_HEIGHT, CARD.idle, className)}>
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
  flipped = false,
  serviceOver = false,
  suspended = false,
  tools,
}: {
  /** The last rally moved the service to the other side. */
  serviceOver?: boolean;
  /** Play is stopped: no points until it goes on. */
  suspended?: boolean;
  /** More small buttons for the row under the cards, away from where points are tapped. */
  tools?: ReactNode;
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
  /** The teams have changed ends: the away side is on the left of the screen. */
  flipped?: boolean;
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
  const order: Side[] = flipped ? ["AWAY", "HOME"] : ["HOME", "AWAY"];

  const status: GameStatus = gameStatus(match, setNumber, set.homeScore, set.awayScore);
  const won = status.won;

  // Who serves: the tracked server, else whoever won the last rally (rally-point scoring).
  const serving: Side | null = set.serviceState?.side ?? lastPoint;
  // Who won the last rally: this phone's last tap, else (no history on this phone, e.g. the
  // game was scored elsewhere) the tracked server, who by the rules won the rally before.
  const lastWinner: Side | null = lastPoint ?? (set.serviceState && set.homeScore + set.awayScore > 0 ? set.serviceState.side : null);
  const boxesOf = (side: Side, onLeft: boolean) =>
    courtBoxes({ side, people: info[side].players, state: set.serviceState, serving, servingScore: serving === null ? 0 : info[serving].score, onLeft });

  // Choosing the first server (tracked matches only): required until chosen, or on request.
  const needsService = !set.serviceState && canTrackService;
  // The side that won a game serves first in the next (BWF Law 10.4). In singles that
  // settles it, so it is set at once; in doubles the winners still pick their server, and
  // the other side its receiver, but only the winners' players can be picked to serve.
  const previousWinner: Side | null =
    setNumber > 1 ? match.sets.find((candidate) => candidate.setNumber === setNumber - 1)?.winner ?? null : null;
  const opening = needsService && previousWinner !== null && set.homeScore + set.awayScore === 0;
  const singles = info.HOME.players.length === 1 && info.AWAY.players.length === 1;
  const autoServe = opening && singles ? previousWinner : null;
  const served = useRef(false);
  useEffect(() => {
    if (autoServe === null || served.current) return;
    served.current = true;
    onService(chooseService(autoServe, 0, 0, { home: 0, away: 0 }));
  }, [autoServe, onService]);
  const [correcting, setCorrecting] = useState(false);
  const [pickedServer, setPickedServer] = useState<{ side: Side; index: number } | null>(null);
  const picking = ((needsService && autoServe === null) || correcting) && won === null;
  const serverSide: Side | null = opening && !correcting ? previousWinner : null;

  // Not once the server was put right by hand, which is no change of service.
  const showServiceOver = serviceOver && won === null && !picking && serving === lastPoint;

  // The interval: the leader has just reached it (8 in a game to 15, 11 in one to 21). In
  // the deciding game the players change ends then too; the screen has already turned.
  const interval = won === null && atInterval(setNumber, set.homeScore, set.awayScore, lastWinner, match.scoringRules);
  // Closed by the referee; asked again if the point is taken off and the interval reached anew.
  const [intervalSeen, setIntervalSeen] = useState(false);
  useEffect(() => {
    if (!interval) setIntervalSeen(false);
  }, [interval]);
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
          <p className="font-semibold">
            {pickedServer !== null
              ? "Ketuk penerima servis"
              : serverSide !== null
                ? `${info[serverSide].label} menang gim ${setNumber - 1}, servis duluan: ketuk pemain yang servis`
                : "Ketuk pemain yang servis"}
          </p>
          {!needsService ? (
            <button type="button" onClick={() => { setCorrecting(false); setPickedServer(null); }} className="rounded-lg px-2 py-1 text-sm text-slate-300 underline">
              Batal
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="relative grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-0 gap-y-2">
        {/* Over the net, so the cards never move under the referee's finger. */}
        <span role="status" className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
          {showServiceOver ? (
            <span key={`${set.homeScore}-${set.awayScore}`} className="rounded-full bg-amber-300 px-2.5 py-1 text-xs font-black tracking-wide text-slate-950 shadow-lg motion-safe:animate-scale-in">
              PINDAH BOLA
            </span>
          ) : null}
        </span>
        {order.flatMap((side, index) => [
          index === 1 ? (
            <Net key="net" />
          ) : null,
          picking ? (
            <PickCard
              key={side}
              info={info[side]}
              step={pickedServer === null ? "server" : "receiver"}
              picked={pickedServer?.side === side ? pickedServer.index : null}
              selectable={pickedServer === null ? serverSide === null || serverSide === side : pickedServer.side !== side}
              onPick={(index) => pick(side, index)}
            />
          ) : (
            <div key={side} className="flex min-w-0 flex-col gap-2">
              <ScoreCard
                info={info[side]}
                boxes={boxesOf(side, index === 0)}
                onLeft={index === 0}
                scored={lastWinner === side}
                badge={status[side === "HOME" ? "home" : "away"]}
                dimmed={won !== null && won !== side}
                disabled={won !== null || suspended}
                onTap={() => tap(side)}
              />
              {/* A point given to the wrong side comes off at once, right under its card. */}
              <button
                type="button"
                aria-label={`Kurangi satu poin ${info[side].label}`}
                disabled={info[side].score === 0}
                onClick={() => onMinus(side)}
                className={cn("flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-white text-lg font-bold text-slate-700 active:scale-[0.97] disabled:opacity-40", index === 0 ? "mr-1.5" : "ml-1.5")}
              >
                <Minus aria-hidden="true" className="size-5" />1
              </button>
            </div>
          ),
        ])}
      </div>

      {status.deuce ? <p className="text-center text-sm font-black tracking-widest text-amber-700">DEUCE</p> : null}

      {/* Before the first rally of a game, what the umpire says. Under the cards, so they do not move when it goes. */}
      {won === null && !picking && set.serviceState && set.homeScore + set.awayScore === 0 ? (
        <ServeScript
          text={serveText({
            match,
            setNumber,
            service: set.serviceState,
            players: { HOME: info.HOME.players, AWAY: info.AWAY.players },
          })}
        />
      ) : null}

      {interval ? (
        <RestCountdown
          key={`interval-${setNumber}`}
          title={`Interval · ${set.homeScore}–${set.awayScore}`}
          seconds={INTERVAL_SECONDS}
          {...(isDecidingGame(setNumber, match.scoringRules) ? { note: "Pindah tempat. Sisi di layar sudah ditukar otomatis." } : {})}
        />
      ) : null}

      {interval && !intervalSeen ? (
        <IntervalPopup
          key={`interval-popup-${setNumber}`}
          score={`${info[order[0]!].score} – ${info[order[1]!].score}`}
          seconds={INTERVAL_SECONDS}
          changeEnds={isDecidingGame(setNumber, match.scoringRules)}
          canUndo={canUndo}
          onContinue={() => setIntervalSeen(true)}
          onUndo={onUndo}
        />
      ) : null}

      {won !== null ? (
        <button
          type="button"
          aria-label="Konfirmasi hasil gim"
          onClick={onConfirm}
          className="flex min-h-16 w-full items-center justify-center gap-3 rounded-2xl bg-brand-700 px-4 text-xl font-black text-white shadow-lg shadow-brand-900/25 active:scale-[0.98] motion-safe:animate-scale-in"
        >
          <CheckCircle2 aria-hidden="true" className="size-7" />
          {/* In screen order (left–right), so it reads like the court above it after a swap. */}
          Gim selesai · {info[order[0]!].score}–{info[order[1]!].score}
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
        {tools}
      </div>
    </section>
  );
}
