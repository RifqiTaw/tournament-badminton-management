"use client";

import type { ScorerMatch, ScorerMatchSummary } from "@tournament/contracts";
import { AlertTriangle, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { rubberStatus, rubberTitle } from "@/lib/team-tie";

type RubberLike = Pick<
  ScorerMatch | ScorerMatchSummary,
  "status" | "rubberNumber" | "rubberDiscipline" | "rubberGender" | "context"
>;

/** The tie a rubber belongs to, or null for an ordinary match. */
export function tieOf(match: RubberLike) {
  return match.context.tie;
}

/**
 * Tie context for a scorer: which partai this is, how the tie stands, who is on court,
 * and — when the rubber no longer matters — plainly why. Renders nothing for an
 * ordinary match, so the existing scoring screen is unchanged.
 */
export function RubberContext({
  match,
  home,
  away,
}: {
  match: RubberLike & { kind: string };
  home: string;
  away: string;
}) {
  const tie = tieOf(match);
  if (match.kind !== "RUBBER" || tie === null) return null;
  const status = rubberStatus(match, { status: tie.status, resultType: null });
  const open = match.status === "SCHEDULED" || match.status === "READY";
  return (
    <section
      aria-label="Pertandingan beregu"
      className="space-y-3 rounded-xl border border-brand-200 bg-brand-50/50 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="size-4 text-brand-700" aria-hidden="true" />
          <p className="font-semibold">
            {rubberTitle(match)}
            <span className="font-normal text-slate-600"> · {tie.roundLabel}</span>
          </p>
        </div>
        <p className="text-sm" aria-label="Skor partai beregu">
          Skor partai{" "}
          <strong className="font-mono text-base">
            {tie.homeRubbersWon}–{tie.awayRubbersWon}
          </strong>
        </p>
      </div>
      {match.context.lineup ? (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-slate-500">{home}</dt>
            <dd className="font-medium">{match.context.lineup.home.join(" / ")}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">{away}</dt>
            <dd className="font-medium">{match.context.lineup.away.join(" / ")}</dd>
          </div>
        </dl>
      ) : open ? (
        <p
          role="alert"
          className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            Susunan pemain partai ini belum diisi panitia, jadi partai belum bisa
            dimulai.
          </span>
        </p>
      ) : null}
      {status.hint ? (
        <p className="text-sm text-slate-700">
          <Badge variant="outline" className="mr-2">
            {status.label}
          </Badge>
          {status.hint}
        </p>
      ) : null}
    </section>
  );
}
