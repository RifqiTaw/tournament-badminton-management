"use client";

import { hideLiveScore } from "@tournament/contracts";
import type { ComponentProps } from "react";

import { MatchDetailView } from "@/components/public/public-views";
import { LiveStatusNotice } from "@/components/realtime/live-status-notice";
import { ScoreAge } from "@/components/realtime/score-age";
import { useLiveMatches } from "@/hooks/use-live-matches";

/**
 * A single match's public page, kept current from the visitor's browser: every point
 * refetches this one match instead of re-rendering the page on the web server, whose API
 * calls share one rate-limit bucket among all viewers.
 */
export function LiveMatchDetail(props: ComponentProps<typeof MatchDetailView>) {
  const { match } = props;
  const live = useLiveMatches({
    ids: [match.id],
    liveIds: match.status === "IN_PROGRESS" ? [match.id] : [],
    subscriptions: [{ scope: "MATCH", id: match.id }],
    revisions: { [match.id]: match.revision },
  });
  const latest = live.matches[match.id];
  const newest = latest && latest.revision > match.revision ? latest : match;
  // Stopped by the organisers: the score already on screen goes too, without a reload.
  const current = live.problem === "paused" ? hideLiveScore(newest) : newest;
  return (
    <div className="space-y-4">
      {current.status === "IN_PROGRESS" ? (
        <LiveStatusNotice
          problem={live.problem}
          lastUpdated={live.lastUpdated}
        />
      ) : null}
      {current.status === "IN_PROGRESS" ? (
        <ScoreAge updatedAt={current.updatedAt} />
      ) : null}
      <MatchDetailView {...props} match={current} />
    </div>
  );
}
