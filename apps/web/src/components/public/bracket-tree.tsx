"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { LinkPending } from "@/components/ui/link-pending";
import { cn } from "@/lib/utils";

export interface BracketTreeSide {
  readonly name: string;
  /** False for a bye or a side still to be decided. */
  readonly isKnown: boolean;
  readonly seed: number | null;
  readonly isWinner: boolean;
  /** "21 18 21", or null while there is nothing to show. */
  readonly score: string | null;
  readonly scoreLabel: string | null;
}

export interface BracketTreeMatch {
  readonly id: string;
  readonly href: string | null;
  readonly isLive: boolean;
  readonly caption: string;
  readonly home: BracketTreeSide;
  readonly away: BracketTreeSide;
}

export interface BracketTreeRound {
  readonly roundNumber: number;
  readonly name: string;
  readonly matches: readonly BracketTreeMatch[];
}

/**
 * The knockout rounds as a tree, one column each. Choosing a round starts the tree there,
 * so a phone does not have to scroll past the early rounds to reach the final.
 */
export function BracketTree({ rounds }: { rounds: readonly BracketTreeRound[] }) {
  const [startRound, setStartRound] = useState(rounds[0]?.roundNumber ?? 1);
  const shown = rounds.filter((round) => round.roundNumber >= startRound);
  return (
    <section aria-label="Bagan pertandingan" className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      {rounds.length > 1 ? (
        <div className="scrollbar-none flex items-center gap-2 overflow-x-auto border-b border-slate-100 p-3 sm:px-6">
          <span className="shrink-0 text-sm text-slate-500">Mulai dari</span>
          {rounds.map((round) => (
            <button
              key={round.roundNumber}
              type="button"
              aria-pressed={round.roundNumber === startRound}
              onClick={() => setStartRound(round.roundNumber)}
              className={cn(
                "min-h-10 shrink-0 rounded-xl px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 motion-reduce:transition-none",
                round.roundNumber === startRound
                  ? "bg-brand-50 text-brand-800"
                  : "text-slate-600 hover:bg-slate-100",
              )}
            >
              {round.name}
            </button>
          ))}
        </div>
      ) : null}
      <div
        tabIndex={0}
        role="region"
        aria-label="Bagan, geser untuk melihat semua babak"
        className="overflow-x-auto p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 sm:p-6"
      >
        <div className="bk bk-screen">
          {shown.map((round, index) => (
            <RoundColumn
              key={round.roundNumber}
              round={round}
              isFirst={index === 0}
              isLast={index === shown.length - 1}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

/** The `bk-*` classes (globals.css) keep matches level with the pair feeding them and draw the lines. */
function RoundColumn({ round, isFirst, isLast }: { round: BracketTreeRound; isFirst: boolean; isLast: boolean }) {
  return (
    <div className="bk-col">
      <h3 className="mb-3 text-center text-sm font-semibold text-slate-700">{round.name}</h3>
      <div className="bk-body">
        {inPairs(round.matches).map((pair) => (
          <div key={pair[0]!.id} className={cn("bk-pair", !isLast && pair.length === 2 && "bk-join")}>
            {pair.map((match) => (
              <div key={match.id} className="bk-cell">
                <div className={cn("relative w-full py-2", !isFirst && "bk-in")}>
                  <BracketMatchCard match={match} />
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Two matches whose winners meet in the next round. */
function inPairs(matches: readonly BracketTreeMatch[]): BracketTreeMatch[][] {
  const pairs: BracketTreeMatch[][] = [];
  for (let index = 0; index < matches.length; index += 2) pairs.push(matches.slice(index, index + 2));
  return pairs;
}

export function BracketMatchCard({ match }: { match: BracketTreeMatch }) {
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-xl border bg-white",
        match.isLive ? "border-brand-500" : "border-slate-200",
        match.href && "transition-colors hover:border-brand-400 motion-reduce:transition-none",
      )}
    >
      <div className="flex h-8 items-center justify-between gap-2 bg-slate-50 px-3 text-xs text-slate-500">
        <span className="truncate">{match.caption}</span>
        {match.isLive ? <Badge className="shrink-0 bg-brand-700 text-white">Live</Badge> : null}
      </div>
      <SideRow side={match.home} />
      <SideRow side={match.away} />
      {match.href ? (
        <Link
          href={match.href}
          aria-label={`Lihat pertandingan ${match.home.name} vs ${match.away.name}`}
          className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        >
          <LinkPending />
        </Link>
      ) : null}
    </div>
  );
}

/** Of a fixed height, so every match is equally tall and the lines meet its middle. */
function SideRow({ side }: { side: BracketTreeSide }) {
  return (
    <div
      className={cn(
        "flex h-12 items-center gap-2 border-t border-slate-100 px-3 text-sm",
        side.isWinner ? "bg-brand-50 font-semibold text-brand-900" : side.isKnown ? "text-slate-700" : "text-slate-400",
      )}
    >
      {side.seed && side.isKnown ? (
        <span title={`Unggulan ${side.seed}`} className="shrink-0 rounded bg-slate-100 px-1.5 text-xs font-semibold text-slate-600">
          {side.seed}
        </span>
      ) : null}
      <span title={side.name} className="line-clamp-2 min-w-0 flex-1 break-words leading-tight">
        {side.name}
      </span>
      {side.isWinner ? <Check aria-label="Pemenang" className="size-4 shrink-0 text-brand-700" /> : null}
      {side.score !== null ? (
        <span aria-label={side.scoreLabel ?? undefined} className="shrink-0 whitespace-nowrap font-semibold tabular-nums">
          {side.score}
        </span>
      ) : null}
    </div>
  );
}
