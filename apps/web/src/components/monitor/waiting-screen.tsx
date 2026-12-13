import type { ScorerMatchSummary } from "@tournament/contracts";

import type { WaitingScreenInfo } from "@/hooks/use-waiting-screen";
import { turnLabel } from "@/lib/schedule-slot";

/**
 * A court with no match on: the tournament's logos, and the match to come, large. Dark,
 * as a white screen dazzles a hall; the logos, made for paper, sit on light plates. Mirrors the waiting screen of `/monitor/tv`.
 *
 * Drawn inside a TvBoard, with its classes (globals.css) and not Tailwind's: a TV browser
 * drops Tailwind's, and the logos would come out at their full size.
 */
export function WaitingScreen({
  info,
  courtName,
  next,
}: {
  info: WaitingScreenInfo;
  courtName: string;
  next: ScorerMatchSummary | null;
}) {
  const details = next
    ? [
        courtName,
        next.calledAt ? "Dipanggil" : "Berikutnya",
        next.matchNumber ? `#${next.matchNumber}` : null,
        next.scheduledAt
          ? new Date(next.scheduledAt).toLocaleTimeString("id-ID", {
              hour: "2-digit",
              minute: "2-digit",
            })
          : turnLabel(next),
      ]
        .filter(Boolean)
        .join(" · ")
    : courtName;
  return (
    <section
      aria-label="Layar tunggu"
      className={`tvb-wait${next ? "" : " big"}`}
    >
      {info.logos.length > 0 ? (
        <div className="tvb-wait-logos">
          {info.logos.map((logo) => (
            <img
              key={logo.id}
              src={logo.dataUrl}
              alt=""
              className="tvb-wait-logo"
            />
          ))}
        </div>
      ) : null}
      {info.tournamentName ? (
        <p className="tvb-wait-name">{info.tournamentName}</p>
      ) : null}
      <p
        className={`tvb-wait-label${!next || next.calledAt ? " called" : ""}`}
      >
        {details}
      </p>
      {next ? (
        <div className="tvb-wait-match">
          <p className="tvb-wait-team home">
            {next.context.homeTeam?.displayName ?? "Belum ditentukan"}
          </p>
          <p className="tvb-wait-vs">
            vs
          </p>
          <p className="tvb-wait-team away">
            {next.context.awayTeam?.displayName ?? "Belum ditentukan"}
          </p>
        </div>
      ) : (
        <p className="tvb-wait-empty">Menunggu pertandingan</p>
      )}
    </section>
  );
}
