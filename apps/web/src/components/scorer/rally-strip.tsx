"use client";

import type { ScorerMatch } from "@tournament/contracts";
import { ChevronDown, ClipboardList, Info } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { SyncRecord } from "@/hooks/use-scorer-sync";
import { gameSheet, type Row } from "@/lib/scoresheet";
import { ralliesOf } from "@/lib/scorer/rally-log";
import { cn } from "@/lib/utils";

const HIDDEN_KEY = "scorer-rally-strip.hidden";
/** Blank boxes ahead, like the paper form: a game to 21 fills about this many. */
const MIN_COLUMNS = 24;

/**
 * The running game as the umpire writes it on the scoresheet: one row per player, each
 * point in the row of the player who won it. Read-only, under the score buttons, and
 * scrolled to the latest point. Built from this phone's taps, like the printed sheet.
 */
export function RallyStrip({
  match,
  record,
  setNumber,
  flipped,
}: {
  match: ScorerMatch;
  record: SyncRecord | null;
  setNumber: number;
  /** The away side is on the left of the screen: its players go on top. */
  flipped: boolean;
}) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(HIDDEN_KEY) === "1");
    } catch {
      // Private mode: always shown.
    }
  }, []);
  const toggle = () => {
    const next = !hidden;
    setHidden(next);
    try {
      if (next) window.localStorage.setItem(HIDDEN_KEY, "1");
      else window.localStorage.removeItem(HIDDEN_KEY);
    } catch {
      // Remembered for this page only.
    }
  };

  const players = {
    home: match.context.players?.home?.length ? match.context.players.home : [match.context.homeTeam?.displayName ?? "Kandang"],
    away: match.context.players?.away?.length ? match.context.players.away : [match.context.awayTeam?.displayName ?? "Tamu"],
  };
  const rallies = record ? ralliesOf(record, setNumber) : null;
  const sheet = rallies && rallies.length > 0 ? gameSheet(rallies, players, match.incidents ?? [], setNumber) : null;
  const columns = sheet?.columns ?? [];
  const blanks = Math.max(1, MIN_COLUMNS - columns.length);

  const scroller = useRef<HTMLDivElement>(null);
  // Keep the latest point in view, like the last box written on paper.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const latest = element.querySelector<HTMLElement>("[data-latest]");
    element.scrollLeft = latest ? Math.max(0, latest.offsetLeft + latest.offsetWidth - element.clientWidth + 48) : 0;
  }, [columns.length, hidden]);

  // The team on the left of the screen first, in the colour of its half of the court.
  const sides = (flipped ? (["AWAY", "HOME"] as const) : (["HOME", "AWAY"] as const)).map((side, position) => ({
    side,
    left: position === 0,
    rows: (side === "HOME" ? players.home : players.away).slice(0, 2).map((name, index) => ({ row: ((side === "HOME" ? 0 : 2) + index) as Row, name })),
  }));
  const service = new Map(sheet?.service.map((mark) => [mark.row, mark.text]) ?? []);
  const played = rallies !== null && rallies.length > 0;
  const current = match.sets.find((set) => set.setNumber === setNumber);
  // Points on the board this phone did not see from 0-0 (taken over mid-game, reloaded).
  const missing = (!played && current !== undefined && current.homeScore + current.awayScore > 0) || (played && sheet === null);
  const score = current ? (flipped ? `${current.awayScore}–${current.homeScore}` : `${current.homeScore}–${current.awayScore}`) : "";

  return (
    <section aria-label={`Lembar skor gim ${setNumber}`} className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!hidden}
        aria-label={hidden ? "Tampilkan lembar skor" : "Sembunyikan lembar skor"}
        className="flex min-h-12 w-full items-center gap-3 px-4 text-left active:bg-slate-50 sm:min-h-14 sm:px-5"
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 sm:size-9">
          <ClipboardList aria-hidden="true" className="size-4 sm:size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-slate-800 sm:text-base">Lembar skor</span>
          <span className="block text-[11px] text-slate-500 sm:text-xs">
            Gim {setNumber}
            {!hidden && !missing && !played ? " · Belum ada poin" : ""}
          </span>
        </span>
        {score ? (
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-sm font-bold tabular-nums text-slate-700 sm:text-base">{score}</span>
        ) : null}
        <ChevronDown aria-hidden="true" className={cn("size-5 shrink-0 text-slate-400 transition-transform", !hidden && "rotate-180")} />
      </button>

      {hidden ? null : missing ? (
        <p className="mx-4 mb-4 flex items-start gap-2 rounded-2xl bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900 sm:mx-5 sm:text-sm">
          <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Urutan poin gim ini tidak terekam lengkap di HP ini, jadi tidak bisa ditampilkan. Skor tetap tercatat seperti biasa.
        </p>
      ) : (
        <div
          ref={scroller}
          className="overflow-x-auto border-t border-slate-100"
          style={{ overscrollBehaviorX: "contain", scrollbarWidth: "thin" }}
        >
          <table className="border-separate border-spacing-0 text-xs tabular-nums sm:text-sm">
            {sides.map(({ side, left, rows }, sideIndex) => (
              <tbody key={side}>
                {rows.map(({ row, name }, rowIndex) => {
                  const edge = sideIndex > 0 && rowIndex === 0;
                  const cell = cn("border-b border-slate-100", edge && "border-t-2 border-t-slate-300");
                  return (
                    <tr key={row}>
                      <th
                        scope="row"
                        title={name}
                        className={cn(
                          cell,
                          "sticky left-0 z-10 w-[7.5rem] max-w-[7.5rem] truncate py-0 pl-3.5 pr-2 text-left font-semibold text-slate-800 shadow-[4px_0_6px_-4px_rgba(15,23,42,0.18)] sm:w-[12rem] sm:max-w-[12rem] sm:pl-4",
                          left ? "bg-brand-50" : "bg-slate-50",
                        )}
                      >
                        {/* The team's half of the court on screen: dark green left, light green right. */}
                        <span aria-hidden="true" className={cn("absolute inset-y-1.5 left-1 w-1.5 rounded-full", left ? "bg-brand-800" : "bg-emerald-400")} />
                        {name}
                      </th>
                      <td className={cn(cell, "w-8 border-r border-r-slate-100 text-center sm:w-10")}>
                        {service.get(row) ? (
                          <span
                            className={cn(
                              "inline-grid size-5 place-items-center rounded-md text-[10px] font-black sm:size-6 sm:text-xs",
                              service.get(row) === "S" ? "bg-brand-700 text-white" : "bg-slate-200 text-slate-700",
                            )}
                          >
                            {service.get(row)}
                          </span>
                        ) : null}
                      </td>
                      {columns.map((marks, column) => {
                        const text = marks.find((mark) => mark.row === row)?.text ?? "";
                        const latest = column === columns.length - 1 && text !== "";
                        const card = /^[A-Za-z]/.test(text);
                        return (
                          <td
                            key={column}
                            data-latest={latest ? "" : undefined}
                            className={cn(cell, "h-8 w-8 min-w-8 border-r border-r-slate-100 p-0 text-center sm:h-10 sm:w-10 sm:min-w-10")}
                          >
                            {text === "" ? null : (
                              <span
                                className={cn(
                                  "inline-grid h-6 min-w-6 place-items-center rounded-md px-1 sm:h-7 sm:min-w-7",
                                  latest ? "bg-brand-600 font-black text-white shadow-sm" : card ? "bg-amber-100 font-bold text-amber-800" : "font-semibold text-slate-700",
                                )}
                              >
                                {text}
                              </span>
                            )}
                          </td>
                        );
                      })}
                      {Array.from({ length: blanks }, (_, index) => (
                        <td key={`blank-${index}`} className={cn(cell, "h-8 w-8 min-w-8 border-r border-r-slate-100 sm:h-10 sm:w-10 sm:min-w-10")} />
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </section>
  );
}
