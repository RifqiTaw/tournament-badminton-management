import type { MatchSummary } from "@tournament/contracts";

import { MatchClock } from "@/components/match-clock";
import { Shuttlecock } from "@/components/public/court-art";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { resultTypeLabel } from "@/lib/labels";
import { rubberKindLabel } from "@/lib/team-tie";

type Side = "HOME" | "AWAY";

/**
 * A relay as the public follows it: the running total, who is on court for the current
 * segment, and what each segment added.
 */
export function RelayScoreboard({
  match,
  home,
  away,
}: {
  match: MatchSummary;
  home: string;
  away: string;
}) {
  const relay = match.relay;
  if (!relay) return null;
  const { checkpoints, segments: kinds } = relay.state.configuration;
  const played = relay.state.segments;
  const names = new Map(
    [...relay.rosters.home, ...relay.rosters.away].map((player) => [player.id, player.name]),
  );
  const named = (ids: readonly string[]) => ids.map((id) => names.get(id) ?? "Pemain");
  const kind = (segment: number) => {
    const entry = kinds?.[segment - 1];
    return entry ? rubberKindLabel(entry.discipline, entry.gender) : null;
  };
  // Stopped by the organisers, or never played: no numbers to show.
  const hidden = !!match.scoreHidden || match.resultType === "WALKOVER";
  const points = (value: number) => (hidden ? "—" : value);
  const live = match.status === "IN_PROGRESS";
  const current = live && relay.canScore ? played.at(-1) : undefined;
  const number = relay.activeSegment;
  const service = current?.serviceState;
  const state = live
    ? current
      ? "Berlangsung"
      : "Menunggu susunan pemain"
    : match.status === "COMPLETED"
      ? match.resultType && match.resultType !== "NORMAL"
        ? resultTypeLabel[match.resultType]
        : "Selesai"
      : match.status === "CANCELLED"
        ? "Dibatalkan"
        : "Belum dimulai";
  const sides = [
    {
      side: "HOME" as Side,
      team: home,
      teamId: match.homeTeamId,
      score: relay.homeScore,
      other: relay.awayScore,
      players: current ? named(current.homeLineup) : [],
    },
    {
      side: "AWAY" as Side,
      team: away,
      teamId: match.awayTeamId,
      score: relay.awayScore,
      other: relay.homeScore,
      players: current ? named(current.awayLineup) : [],
    },
  ];

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden rounded-3xl border-brand-200 bg-white shadow-xl shadow-brand-950/10">
        <CardContent className="p-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-100 bg-brand-50/70 px-4 py-3 sm:px-7">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-bold text-brand-950">
                {number === null
                  ? "Estafet"
                  : [`Segmen ${number}`, kind(number)].filter(Boolean).join(" · ")}
              </span>
              <MatchClock startedAt={match.startedAt} endedAt={match.completedAt} className="text-sm text-brand-900" />
              {current ? (
                <Badge className="gap-1.5 bg-brand-700 text-white">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-white motion-safe:animate-pulse" />
                  Live
                </Badge>
              ) : null}
            </div>
            <span className="text-xs font-semibold text-brand-800 sm:text-sm">
              {current && number !== null ? `Target ${checkpoints[number - 1]}` : state}
            </span>
          </div>
          <div className="divide-y divide-slate-100 px-4 sm:px-7 md:grid md:grid-cols-2 md:divide-x md:divide-y-0" role="status" aria-label="Skor estafet" aria-atomic="true">
            {sides.map((entry) => {
              const winner = match.winnerTeamId !== null && match.winnerTeamId === entry.teamId;
              return (
                <div key={entry.side} className="grid min-h-28 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-4 sm:min-h-36 sm:py-5 md:flex md:flex-col md:justify-between md:gap-4 md:px-5 md:py-8 md:text-center">
                  <div className="min-w-0">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-widest text-slate-500 sm:text-xs">
                      {entry.side === "HOME" ? "Kandang" : "Tamu"}
                      {winner ? " · Pemenang" : ""}
                    </p>
                    {(entry.players.length ? entry.players : [entry.team]).map((player, index) => (
                      <p key={index} className="break-words text-sm font-bold leading-snug text-slate-900 sm:text-lg">
                        {player}
                        {service?.side === entry.side && service.playerIndex === index ? (
                          <span role="img" aria-label="sedang servis" className="ml-1.5 inline-flex align-middle text-brand-700">
                            <Shuttlecock className="size-4" />
                          </span>
                        ) : null}
                      </p>
                    ))}
                    {entry.players.length ? (
                      <p className="mt-1 break-words text-xs font-semibold text-brand-800">{entry.team}</p>
                    ) : null}
                  </div>
                  <p className={`text-6xl font-black leading-none tracking-tight tabular-nums sm:text-8xl md:text-9xl ${!hidden && (winner || entry.score > entry.other) ? "text-brand-700" : "text-slate-900"}`}>
                    <span className="sr-only">{entry.team}: </span>
                    {points(entry.score)}
                  </p>
                </div>
              );
            })}
          </div>
          <ol aria-label="Target segmen" className="flex flex-wrap justify-center gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-2.5 text-xs">
            {checkpoints.map((checkpoint, index) => {
              const done = Math.max(relay.homeScore, relay.awayScore) >= checkpoint;
              return (
                <li
                  key={checkpoint}
                  aria-current={number === index + 1 ? "step" : undefined}
                  className={`rounded-full border px-3 py-1 font-semibold tabular-nums ${number === index + 1 ? "border-brand-700 bg-brand-700 text-white" : done && !hidden ? "border-brand-200 bg-brand-50 text-brand-800" : "border-slate-200 bg-white text-slate-500"}`}
                >
                  Segmen {index + 1} · {checkpoint}
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>

      {played.length > 0 && !match.scoreHidden ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardContent className="p-0">
            <h2 className="border-b border-slate-100 px-4 py-3 font-bold text-slate-900 sm:px-7">Riwayat segmen</h2>
            <ol className="divide-y divide-slate-100">
              {played.map((segment, index) => {
                const before = played[index - 1];
                return (
                  <li key={segment.segmentNumber} className="px-4 py-3 sm:px-7">
                    <p className="mb-2 text-center text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      {[`Segmen ${segment.segmentNumber}`, kind(segment.segmentNumber)].filter(Boolean).join(" · ")}
                    </p>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 text-sm">
                      <div className="min-w-0 text-right">
                        {named(segment.homeLineup).map((player, i) => (
                          <p key={i} className="break-words font-medium text-slate-800">{player}</p>
                        ))}
                      </div>
                      <div className="text-center tabular-nums">
                        <p className="text-xl font-black text-slate-900">
                          {segment.homeScore}–{segment.awayScore}
                        </p>
                        <p className="text-xs text-slate-500">
                          +{segment.homeScore - (before?.homeScore ?? 0)} / +{segment.awayScore - (before?.awayScore ?? 0)}
                        </p>
                      </div>
                      <div className="min-w-0">
                        {named(segment.awayLineup).map((player, i) => (
                          <p key={i} className="break-words font-medium text-slate-800">{player}</p>
                        ))}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
