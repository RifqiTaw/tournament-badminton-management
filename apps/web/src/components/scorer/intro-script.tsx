"use client";

import type { ScorerMatch, ServiceState } from "@tournament/contracts";
import { ArrowLeftRight, Megaphone } from "lucide-react";
import type { ReactNode } from "react";

import type { Side } from "@/lib/scorer/local-rules";

const ORDINAL = ["pertama", "kedua", "ketiga", "keempat", "kelima"];

type Introduced = Pick<ScorerMatch, "context">;

/** "Alice dan Anya dari PB Happy": how an umpire says it, so it can be read out as written. */
function introduce(players: string[], clubs: string[] | undefined): string {
  const names = players.join(" dan ");
  return clubs && clubs.length > 0 ? `${names} dari ${clubs.join(" dan ")}` : names;
}

const clubsOf = (match: Introduced, side: Side) => (side === "HOME" ? match.context.clubs?.home : match.context.clubs?.away);

/**
 * What the umpire says before starting the match. Left and right are the umpire's, which
 * is how the screen shows the court.
 */
export function openingText(match: Introduced, leftSide: Side): string {
  const rightSide: Side = leftSide === "HOME" ? "AWAY" : "HOME";
  const { players, lineup, homeTeam, awayTeam } = match.context;
  const people = (side: Side): string => {
    const home = side === "HOME";
    const named = [players, lineup].map((source) => (home ? source?.home : source?.away)).find((names) => names && names.length > 0);
    return introduce(named ?? [(home ? homeTeam : awayTeam)?.displayName ?? (home ? "Kandang" : "Tamu")], clubsOf(match, side));
  };
  return `Hadirin sekalian, di sebelah kanan saya, ${people(rightSide)}; di sebelah kiri saya, ${people(leftSide)}.`;
}

/** What the umpire says once the server is known, before the first rally of a game. */
export function serveText({
  match,
  setNumber,
  service,
  players,
}: {
  match: Introduced;
  setNumber: number;
  service: ServiceState;
  players: Record<Side, string[]>;
}): string {
  const receiverSide: Side = service.side === "HOME" ? "AWAY" : "HOME";
  const server = players[service.side][service.playerIndex] ?? players[service.side][0] ?? "";
  // 0–0: server and receiver both stand in their right service courts.
  const receiverIndex = players[receiverSide].length > 1 ? (receiverSide === "HOME" ? service.homeRight : service.awayRight) : 0;
  const receiver = players[receiverSide][receiverIndex] ?? players[receiverSide][0] ?? "";
  const serve = `${introduce([server], clubsOf(match, service.side))} servis ke ${introduce([receiver], clubsOf(match, receiverSide))}.\nKosong sama, main!`;
  return setNumber > 1 ? `Gim ${ORDINAL[setNumber - 1] ?? setNumber}.\n${serve}` : serve;
}

function Script({ label, title, text, action }: { label: string; title: string; text: string; action?: ReactNode }) {
  return (
    <section aria-label={label} className="rounded-2xl bg-amber-50 p-3 ring-2 sm:p-4 ring-inset ring-amber-400">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-black uppercase leading-tight text-amber-900 sm:text-sm">
          <Megaphone aria-hidden="true" className="size-5 shrink-0" />
          {title}
        </h3>
        {action}
      </div>
      <p className="mt-1.5 whitespace-pre-line text-base font-bold leading-snug text-slate-950 sm:text-lg sm:leading-relaxed">{text}</p>
    </section>
  );
}

/** Right above "Mulai": read out first, then start. */
export function OpeningScript({ match, flipped, onFlip }: { match: Introduced; flipped: boolean; onFlip: () => void }) {
  return (
    <Script
      label="Teks pembuka wasit"
      title="Baca dulu"
      text={openingText(match, flipped ? "AWAY" : "HOME")}
      action={
        <button
          type="button"
          aria-pressed={flipped}
          onClick={onFlip}
          className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-2.5 text-xs font-semibold text-slate-800 sm:text-sm active:scale-95"
        >
          <ArrowLeftRight aria-hidden="true" className="size-4" />
          Tukar sisi
        </button>
      }
    />
  );
}

/** Under the score cards, once the server is chosen, until the first rally. */
export function ServeScript({ text }: { text: string }) {
  // No heading: it has to fit under the cards on a small phone.
  return (
    <section aria-label="Teks servis wasit" className="flex gap-2 rounded-2xl bg-amber-50 p-3 ring-2 ring-inset ring-amber-400">
      <Megaphone aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-amber-900" />
      <p className="whitespace-pre-line text-base font-bold leading-snug text-slate-950">{text}</p>
    </section>
  );
}
