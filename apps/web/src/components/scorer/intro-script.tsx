"use client";

import type { ScorerMatch, ServiceState } from "@tournament/contracts";
import { ChevronDown, ChevronUp, Megaphone } from "lucide-react";
import { useEffect, useState } from "react";

import type { Side } from "@/lib/scorer/local-rules";

const HIDDEN_KEY = "scorer-intro.v1";

const ORDINAL = ["pertama", "kedua", "ketiga", "keempat", "kelima"];

/** "Alice dan Anya dari PB Happy": how an umpire says it, so it can be read out as written. */
function introduce(players: string[], clubs: string[] | undefined): string {
  const names = players.join(" dan ");
  return clubs && clubs.length > 0 ? `${names} dari ${clubs.join(" dan ")}` : names;
}

/**
 * What the umpire says before the first rally of a game. Left and right are the umpire's,
 * which is how the screen shows the court: they follow the sides as they stand on screen
 * now, after any change of ends or swap by hand.
 */
export function introText({
  match,
  setNumber,
  service,
  players,
  leftSide,
}: {
  match: ScorerMatch;
  setNumber: number;
  service: ServiceState;
  players: Record<Side, string[]>;
  /** The side on the screen's left. */
  leftSide: Side;
}): string {
  const rightSide: Side = leftSide === "HOME" ? "AWAY" : "HOME";
  const clubs = (side: Side) => (side === "HOME" ? match.context.clubs?.home : match.context.clubs?.away);
  const receiverSide: Side = service.side === "HOME" ? "AWAY" : "HOME";
  const server = players[service.side][service.playerIndex] ?? players[service.side][0] ?? "";
  // 0–0: server and receiver both stand in their right service courts.
  const receiverIndex = players[receiverSide].length > 1 ? (receiverSide === "HOME" ? service.homeRight : service.awayRight) : 0;
  const receiver = players[receiverSide][receiverIndex] ?? players[receiverSide][0] ?? "";
  // The serve is read after a pause (a blank line), with each name followed by its club.
  const serve = `${introduce([server], clubs(service.side))} servis ke ${introduce([receiver], clubs(receiverSide))}.\nKosong sama, main!`;
  if (setNumber > 1) return `Gim ${ORDINAL[setNumber - 1] ?? setNumber}.\n\n${serve}`;
  return `Hadirin sekalian, di sebelah kanan saya, ${introduce(players[rightSide], clubs(rightSide))}; di sebelah kiri saya, ${introduce(players[leftSide], clubs(leftSide))}.\n\n${serve}`;
}

/** The umpire's opening words, under the score cards until the first rally; can be folded away. */
export function IntroScript({ text }: { text: string }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(HIDDEN_KEY) === "hidden");
    } catch {
      // Shown when it cannot be remembered.
    }
  }, []);
  const toggle = () => {
    setHidden((current) => {
      const next = !current;
      try {
        if (next) window.localStorage.setItem(HIDDEN_KEY, "hidden");
        else window.localStorage.removeItem(HIDDEN_KEY);
      } catch {
        // Folding still works on screen.
      }
      return next;
    });
  };
  return (
    <section aria-label="Teks pembuka wasit" className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
      <button
        type="button"
        aria-expanded={!hidden}
        onClick={toggle}
        className="flex w-full items-center justify-between gap-2 text-left text-xs font-bold uppercase tracking-wide text-slate-500"
      >
        <span className="flex items-center gap-1.5">
          <Megaphone aria-hidden="true" className="size-4" />
          Teks pembuka
        </span>
        <span className="flex items-center gap-1 normal-case tracking-normal">
          {hidden ? "Tampilkan" : "Sembunyikan"}
          {hidden ? <ChevronDown aria-hidden="true" className="size-4" /> : <ChevronUp aria-hidden="true" className="size-4" />}
        </span>
      </button>
      {hidden ? null : <p className="mt-2 whitespace-pre-line text-base font-semibold leading-relaxed text-slate-900">{text}</p>}
    </section>
  );
}
