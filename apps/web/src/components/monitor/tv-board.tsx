"use client";

import type { ScorerMatchSummary } from "@tournament/contracts";
import { Fragment, memo, type ReactNode } from "react";

import { MatchClock } from "@/components/match-clock";
import { activeGame, gameLabel, markedSide, type BoardScore, type BoardSide } from "@/lib/monitor-board";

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
      {next.scheduledAt ? <span className="muted">{` · ${timeOf(next.scheduledAt)}`}</span> : null}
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
  className?: string;
}) {
  const active = score ? activeGame(score.sets) : null;
  const marked = shown && score ? markedSide(score, shown) : null;
  const finished = score?.status === "COMPLETED";

  return (
    <section aria-label={courtName} className={`tvb${className ? ` ${className}` : ""}`}>
      <div className="tvb-stage">
        <header className="tvb-header">
          <span className="tvb-court">{courtName}</span>
          <span className="tvb-info" aria-hidden="true" />
          {shown && score ? <span className="tvb-game">{gameLabel(score)}</span> : null}
          {shown && score ? <MatchClock bare startedAt={score.startedAt} endedAt={score.completedAt} className="tvb-clock" /> : null}
          <span className={`tvb-conn${connection === "down" ? " bad" : ""}`}>{CONNECTION_LABEL[connection]}</span>
          {tools ? <span className="tvb-tools">{tools}</span> : null}
        </header>

        {shown && score ? (
          <section aria-label="Skor" className="tvb-board">
            {SIDES.map((side) => {
              const players = playersOf(shown, side);
              const clubs = shown.context.clubs?.[side];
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
                      <div className="tvb-club" data-club={side} title={clubs.join(" / ")}>
                        {clubs.join(" / ")}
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
            {staleMinutes !== null ? (
              <p role="status" className="tvb-stale">
                Skor terakhir masuk {staleMinutes} menit lalu · menunggu sinkron dari HP wasit
              </p>
            ) : null}
          </section>
        ) : shown ? (
          <div className="tvb-board">
            <p className="tvb-empty">Memuat skor…</p>
          </div>
        ) : (
          // Nothing on court (also right after a match ends): what comes next, large.
          <div className="tvb-board">
            <p className="tvb-waiting">Menunggu pertandingan selanjutnya</p>
            {next ? (
              <>
                <p className="tvb-waiting-label">
                  {next.calledAt ? "Dipanggil" : "Berikutnya"}
                  {next.matchNumber ? ` · #${next.matchNumber}` : ""}
                  {next.scheduledAt ? ` · ${timeOf(next.scheduledAt)}` : ""}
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

        {shown ? (
          <footer className="tvb-footer">
            <NextLine next={next} />
          </footer>
        ) : null}
      </div>
    </section>
  );
});
