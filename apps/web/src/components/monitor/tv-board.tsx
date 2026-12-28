"use client";

import type { ScorerMatchSummary } from "@tournament/contracts";
import { Fragment, memo, useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { MatchClock } from "@/components/match-clock";
import { activeGame, gameLabel, isTrio, markedSide, STAGE_RATIO, STRIP_RATIO, type BoardScore, type BoardSide } from "@/lib/monitor-board";
import { turnLabel } from "@/lib/schedule-slot";

export type BoardConnection = "live" | "device" | "down";

const CONNECTION_LABEL: Record<BoardConnection, string> = {
  live: "Tersambung",
  device: "Langsung dari HP wasit",
  down: "Menyambung ulang…",
};

const SIDES: BoardSide[] = ["home", "away"];

const teamName = (match: ScorerMatchSummary, side: BoardSide) =>
  (side === "home" ? match.context.homeTeam : match.context.awayTeam)?.displayName ?? "Belum ditentukan";

const playersOf = (match: ScorerMatchSummary, side: BoardSide) => {
  const players = match.context.players?.[side];
  return players?.length ? players : [teamName(match, side)];
};

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });

/**
 * The board's unit in pixels for engines without container units (see `.tvb` in
 * globals.css), where CSS alone would size every cell of the grid from the whole screen.
 * Undefined elsewhere: the style sheet does it.
 */
function useMeasuredUnit(ratio: number) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [unit, setUnit] = useState<string>();
  useEffect(() => {
    if (node === null || typeof CSS === "undefined" || CSS.supports?.("width: 1cqw") !== false) return;
    const read = () => {
      const { clientWidth: width, clientHeight: height } = node;
      if (width > 0 && height > 0) setUnit(`${Math.min(width / 100, height / (ratio * 100))}px`);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, ratio]);
  return [setNode, unit] as const;
}

/** "Dipanggil · #8: Charlie vs Delta · 16.30": the match after the one on court. */
function NextLine({ next }: { next: ScorerMatchSummary | null }) {
  if (next === null) return <span className="muted">Tidak ada pertandingan berikutnya di lapangan ini.</span>;
  return (
    <>
      <span className={next.calledAt ? "called" : "muted"}>
        {next.calledAt ? "Dipanggil" : "Berikutnya"}
        {next.matchNumber ? ` · #${next.matchNumber}` : ""}:{" "}
      </span>
      <span className="team">{teamName(next, "home")}</span>
      <span className="muted"> vs </span>
      <span className="team">{teamName(next, "away")}</span>
      {next.scheduledAt ? <span className="muted">{` · ${timeOf(next.scheduledAt)}`}</span> : turnLabel(next) ? <span className="muted">{` · ${turnLabel(next)}`}</span> : null}
    </>
  );
}

/**
 * One court's board, drawn like the TV-browser page the customer asked for: the court and
 * game up top, one broadcast-style row per side (names in capitals, club under them,
 * earlier games small, the points big), and the next match at the bottom. Purely
 * presentational: the same board fills a TV or one cell of the all-courts grid.
 */
export const TvBoard = memo(function TvBoard({
  courtName,
  shown,
  score,
  next,
  connection,
  staleMinutes,
  tools,
  waiting = null,
  strip = false,
  className,
}: {
  courtName: string;
  /** The match on court, or the one just finished (its result stays up). */
  shown: ScorerMatchSummary | null;
  score: BoardScore | null;
  next: ScorerMatchSummary | null;
  connection: BoardConnection;
  /** Minutes since the last score, once it is long enough to warn about; else null. */
  staleMinutes: number | null;
  /** Small controls at the end of the header (all courts, fullscreen…), faded until hovered. */
  tools?: ReactNode;
  /** Shown with nothing on court, in place of the plain "what comes next" (the logos). */
  waiting?: ReactNode;
  /** One of three courts stacked over the full width: what comes next moves up into the header. */
  strip?: boolean;
  className?: string;
}) {
  const active = score ? activeGame(score.sets) : null;
  const marked = shown && score ? markedSide(score, shown) : null;
  // In a relay the names are the segment's players, and the squad takes the club's line.
  const segmentPlayers = score?.players ?? null;
  const finished = score?.status === "COMPLETED";
  const idle = waiting !== null && shown === null;
  const [boardRef, unit] = useMeasuredUnit(strip ? STRIP_RATIO : STAGE_RATIO);
  const staleText = staleMinutes === null ? null : `Skor terakhir masuk ${staleMinutes} menit lalu · menunggu sinkron dari HP wasit`;

  return (
    <section ref={boardRef} aria-label={courtName} className={`tvb${idle ? " idle" : ""}${strip ? " tvb-strip" : ""}${className ? ` ${className}` : ""}`}>
      <div className="tvb-stage" style={unit ? ({ "--u": unit } as CSSProperties) : undefined}>
        <header className="tvb-header">
          {/* The waiting screen names the court itself, large. */}
          <span className="tvb-court">{idle ? null : courtName}</span>
          {strip ? null : <span className="tvb-info" aria-hidden="true" />}
          {shown && score ? <span className="tvb-game">{gameLabel(score)}</span> : null}
          {shown && score ? <MatchClock bare startedAt={score.startedAt} endedAt={score.completedAt} className="tvb-clock" /> : null}
          {strip ? (
            <span className="tvb-coming">{staleText ? <span role="status" className="called">{staleText}</span> : <NextLine next={next} />}</span>
          ) : null}
          <span className={`tvb-conn${connection === "down" ? " bad" : ""}`}>{CONNECTION_LABEL[connection]}</span>
          {tools ? <span className="tvb-tools">{tools}</span> : null}
        </header>

        {shown && score ? (
          <section aria-label="Skor" className="tvb-board">
            {SIDES.map((side) => {
              const trio = isTrio(segmentPlayers?.[side]);
              const players = trio ? [teamName(shown, side)] : (segmentPlayers?.[side] ?? playersOf(shown, side));
              const clubs = trio ? (segmentPlayers?.[side] ?? []) : segmentPlayers ? [teamName(shown, side)] : shown.context.clubs?.[side];
              // The lit side is the serving side; in doubles the server is also named for screen readers.
              const servingIndex =
                !finished && active?.status === "IN_PROGRESS" && active.serviceState?.side === side.toUpperCase()
                  ? active.serviceState.playerIndex
                  : -1;
              return (
                <div key={side} className={`tvb-side ${side}${marked === side ? " on" : ""}`}>
                  <div className="tvb-names">
                    <div className="tvb-name">
                      {players.map((name, index) => (
                        <Fragment key={index}>
                          {index > 0 ? <span className="tvb-sep"> / </span> : null}
                          <span className="tvb-player">{name}</span>
                          {index === servingIndex && shown.context.players?.[side]?.[index] ? (
                            <span role="img" aria-label={`${name} sedang servis`} className="sr-only" />
                          ) : null}
                        </Fragment>
                      ))}
                    </div>
                    {clubs?.length ? (
                      <div className={`tvb-club${trio ? " tvb-trio" : ""}`} data-club={side} title={clubs.join(" / ")}>
                        {trio
                          ? clubs.map((name, index) => (
                              <Fragment key={index}>
                                {index > 0 ? <span className="tvb-sep"> / </span> : null}
                                <span className="tvb-player">{name}</span>
                              </Fragment>
                            ))
                          : clubs.join(" / ")}
                      </div>
                    ) : null}
                  </div>
                  <div className="tvb-games">
                    {score.sets
                      .filter((set) => set !== active)
                      .map((set) => (
                        <span key={set.setNumber}>{side === "home" ? set.homeScore : set.awayScore}</span>
                      ))}
                  </div>
                  <div aria-label={`Poin ${teamName(shown, side)}`} className="tvb-points">
                    {active ? (side === "home" ? active.homeScore : active.awayScore) : 0}
                  </div>
                </div>
              );
            })}
            {staleText && !strip ? (
              <p role="status" className="tvb-stale">
                {staleText}
              </p>
            ) : null}
          </section>
        ) : shown ? (
          <div className="tvb-board">
            <p className="tvb-empty">Memuat skor…</p>
          </div>
        ) : idle ? (
          <div className="tvb-board">{waiting}</div>
        ) : (
          // Nothing on court (also right after a match ends): what comes next, large.
          <div className="tvb-board">
            <p className="tvb-waiting">Menunggu pertandingan selanjutnya</p>
            {next ? (
              <>
                <p className="tvb-waiting-label">
                  {next.calledAt ? "Dipanggil" : "Berikutnya"}
                  {next.matchNumber ? ` · #${next.matchNumber}` : ""}
                  {next.scheduledAt ? ` · ${timeOf(next.scheduledAt)}` : turnLabel(next) ? ` · ${turnLabel(next)}` : ""}
                </p>
                <p className="tvb-waiting-team home">{teamName(next, "home")}</p>
                <p className="tvb-waiting-vs">vs</p>
                <p className="tvb-waiting-team away">{teamName(next, "away")}</p>
              </>
            ) : (
              <p className="tvb-waiting-label">Tidak ada pertandingan berikutnya di lapangan ini.</p>
            )}
          </div>
        )}

        {shown && !strip ? (
          <footer className="tvb-footer">
            <NextLine next={next} />
          </footer>
        ) : null}
      </div>
    </section>
  );
});
