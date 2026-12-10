"use client";

import type { Scoresheet } from "@tournament/contracts";
import { RefreshCw } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PrintFrame, PrintPending } from "@/components/print/print-shell";
import { Button } from "@/components/ui/button";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import {
  COLUMNS,
  durationText,
  matchNumberText,
  scoresheetBlocks,
  scoresheetNotes,
  scoresheetPages,
  type Block,
} from "@/lib/scoresheet";

// Millimetres on an A4 landscape page with 10 mm margins (277 x 190).
const WIDTH = 277;
const ROW = 4.8;
const NAME = 40;
const SERVICE = 6.7;
const CELL = (WIDTH - NAME - SERVICE) / COLUMNS;
const GRID = NAME + SERVICE;

export function ScoresheetPrint({ matchId }: { matchId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(() => adminApi.matches.scoresheet(api, matchId), [api, matchId]);

  if (!resource.data) return <PrintPending error={resource.error} label="Menyiapkan scoresheet…" />;
  const sheet = resource.data;
  const { match, context } = sheet;
  const blocks = scoresheetBlocks(sheet);
  const pages = scoresheetPages(blocks);
  const byHand = [...new Set(blocks.filter((block) => block.byHand).map((block) => block.setNumber))];
  const number = matchNumberText(match.roundLabel, match.matchNumber);

  return (
    <PrintFrame
      documentTitle={`Scoresheet ${context.category.code} ${number}`}
      orientation="landscape"
      backHref={`/admin/matches/${match.id}`}
      controls={
        <Button variant="outline" size="sm" onClick={() => void resource.reload()}>
          <RefreshCw aria-hidden="true" className="size-4" />
          Muat ulang
        </Button>
      }
    >
      <div className="space-y-2 print:hidden">
        {match.status === "COMPLETED" ? null : (
          <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Pertandingan ini belum selesai. Cetak setelah selesai supaya isinya lengkap.
          </p>
        )}
        {byHand.length === 0 ? null : (
          <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Urutan poin gim {byHand.join(", ")} tidak terekam lengkap, jadi kotaknya dikosongkan untuk diisi tangan. Kalau
            pertandingan baru saja selesai, tunggu sebentar lalu muat ulang.
          </p>
        )}
      </div>
      <div className="overflow-x-auto print:overflow-visible">
        {pages.map((page, index) => (
          <Sheet key={index} sheet={sheet} blocks={page} number={number} first={index === 0} />
        ))}
      </div>
    </PrintFrame>
  );
}

function Sheet({ sheet, blocks, number, first }: { sheet: Scoresheet; blocks: readonly Block[]; number: string; first: boolean }) {
  const { match, context, timezone } = sheet;
  const clock = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const when = match.scheduledAt ?? match.startedAt;
  const date = when === null
    ? ""
    : `${new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short" }).format(new Date(when))} ${new Intl.DateTimeFormat("en-GB", { timeZone: timezone, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(when))}`;
  const home = context.players?.home ?? [];
  const away = context.players?.away ?? [];
  const names = [home[0] ?? "", home[1] ?? "", away[0] ?? "", away[1] ?? ""];
  const notes = scoresheetNotes(sheet, clock);
  const won = (teamId: string | null) => teamId !== null && match.winnerTeamId === teamId;

  return (
    <section
      aria-label="Scoresheet"
      className={first ? "bg-white text-black" : "print-break-before mt-8 bg-white text-black print:mt-0"}
      style={{ width: `${WIDTH}mm`, height: "188mm", position: "relative", fontFamily: "Arial, Helvetica, sans-serif", overflow: "hidden" }}
    >
      <At x={0} y={0} w={205} style={{ fontSize: "5mm", fontWeight: 700, textTransform: "uppercase" }}>{context.tournament.name}</At>
      <Line x={0} y={14} label="Event:" gap={11}><b>{context.category.code}</b></Line>
      <Line x={0} y={21} label="No:" gap={11}><b>{number}</b></Line>
      <Line x={0} y={28} label="Date:" gap={11}><b>{date}</b></Line>
      <Line x={44} y={28} label="Time:" gap={10}><b>{match.scheduledAt ? clock(match.scheduledAt) : ""}</b></Line>

      <Side x={72} names={home} fallback={context.homeTeam?.displayName} clubs={context.clubs?.home} square="left" won={won(match.homeTeamId)} />
      <At x={128} y={6} w={26} style={{ fontSize: "3.3mm", textAlign: "center" }}>Score</At>
      <div style={{ ...box(128, 11, 26, 22.5), fontSize: "4mm", fontWeight: 700 }}>
        {[0, 1, 2].map((index) => {
          const set = match.sets[index];
          return (
            <div key={index} style={{ height: "7.3mm", display: "grid", gridTemplateColumns: "1fr 4mm 1fr", alignItems: "center", textAlign: "center", borderTop: index === 0 ? undefined : "0.25mm solid #000" }}>
              <span>{set?.homeScore ?? ""}</span>
              <span>:</span>
              <span>{set?.awayScore ?? ""}</span>
            </div>
          );
        })}
      </div>
      <Side x={158} names={away} fallback={context.awayTeam?.displayName} clubs={context.clubs?.away} square="right" won={won(match.awayTeamId)} />
      <Line x={176} y={37.5} label="Shuttles:" gap={16}><b>{sheet.shuttlesUsed > 0 ? sheet.shuttlesUsed : ""}</b></Line>

      {([
        ["Court:", context.court?.name ?? ""],
        ["Umpire:", ""],
        ["Service Judge:", ""],
        ["Start Match:", match.startedAt ? clock(match.startedAt) : ""],
        ["End Match:", match.completedAt ? clock(match.completedAt) : ""],
        ["Duration:", durationText(match.startedAt, match.completedAt)],
      ] as const).map(([label, value], index) => (
        <Line key={label} x={217} y={1 + index * 7.2} label={label} gap={24}>
          <span style={{ display: "inline-block", width: "36mm", minHeight: "4.4mm", borderBottom: "0.3mm dotted #000", fontWeight: 700 }}>{value}</span>
        </Line>
      ))}

      <div style={{ position: "absolute", left: 0, top: "45mm" }}>
        {blocks.map((block, index) => (
          <BlockGrid key={index} block={block} names={names} />
        ))}
      </div>

      {notes.length === 0 || !first ? null : (
        <div style={{ position: "absolute", left: 0, top: "167mm", width: `${WIDTH}mm`, height: "9mm", fontSize: "2.5mm", lineHeight: "3mm", overflow: "hidden" }}>
          <b>Catatan: </b>
          {notes.join("; ")}
        </div>
      )}
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: "11mm", borderBottom: "0.35mm solid #000", fontSize: "3.6mm", fontWeight: 700 }}>
        <span style={{ position: "absolute", left: "118mm", bottom: "0.6mm" }}>Umpire:</span>
        <span style={{ position: "absolute", left: "200mm", bottom: "0.6mm" }}>Referee:</span>
      </div>
    </section>
  );
}

const box = (x: number, y: number, w: number, h: number): CSSProperties => ({ position: "absolute", left: `${x}mm`, top: `${y}mm`, width: `${w}mm`, height: `${h}mm`, border: "0.5mm solid #000", boxSizing: "border-box" });

function At({ x, y, w, style, children }: { x: number; y: number; w: number; style: CSSProperties; children: ReactNode }) {
  return <div style={{ position: "absolute", left: `${x}mm`, top: `${y}mm`, width: `${w}mm`, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", ...style }}>{children}</div>;
}

function Line({ x, y, label, gap, children }: { x: number; y: number; label: string; gap: number; children: ReactNode }) {
  return (
    <div style={{ position: "absolute", left: `${x}mm`, top: `${y}mm`, fontSize: "3.5mm", lineHeight: "4.6mm", whiteSpace: "nowrap" }}>
      {label}
      <span style={{ position: "absolute", left: `${gap}mm` }}>{children}</span>
    </div>
  );
}

function Side({ x, names, fallback, clubs, square, won }: { x: number; names: readonly string[]; fallback: string | undefined; clubs: readonly string[] | undefined; square: "left" | "right"; won: boolean }) {
  const rows = [names[0] ?? fallback ?? "", names[1] ?? "", (clubs ?? []).join(", ")];
  return (
    <>
      <div style={box(square === "left" ? x - 5 : x + 51.5, 11, 5.5, 7.8)} />
      <div style={box(x, 11, 52, 22.5)}>
        {rows.map((text, index) => (
          <div key={index} style={{ height: "7.3mm", borderTop: index === 0 ? undefined : index === 1 ? "0.25mm dashed #000" : "0.25mm solid #000" }}>
            <svg viewBox="0 0 51 7.3" style={{ display: "block", width: "51mm", height: "7.3mm" }}>
              <FitText x={2.5} y={5} width={47} size={3.6}>{text}</FitText>
            </svg>
          </div>
        ))}
      </div>
      {won ? <div aria-label="Pemenang" style={{ position: "absolute", left: `${x - 1.5}mm`, top: "8.8mm", width: "55mm", height: "19mm", border: "0.5mm solid #000", borderRadius: "50%" }} /> : null}
    </>
  );
}

/** Text squeezed to its width when it is too long: a name is never cut off. */
function FitText({ x, y, width, size, children }: { x: number; y: number; width: number; size: number; children: string }) {
  const tooLong = children.length * size * 0.66 > width;
  return (
    <text x={x} y={y} fontSize={size} {...(tooLong ? { textLength: width, lengthAdjust: "spacingAndGlyphs" as const } : {})}>
      {children}
    </text>
  );
}

function BlockGrid({ block, names }: { block: Block; names: readonly string[] }) {
  const height = ROW * 4;
  const middle = (row: number) => row * ROW + ROW / 2;
  const radius = Math.min(CELL * 1.05, height / 2 - 0.6);
  return (
    <svg viewBox={`-0.3 -0.3 ${WIDTH + 0.6} ${height + 0.6}`} style={{ display: "block", width: `${WIDTH}mm`, height: `${height + 0.6}mm`, marginBottom: "0.6mm" }}>
      <rect x={0} y={ROW * 2} width={WIDTH} height={ROW * 2} fill="#e5e7eb" />
      {[1, 2, 3].map((row) => <line key={row} x1={0} x2={WIDTH} y1={row * ROW} y2={row * ROW} stroke="#000" strokeWidth={row === 2 ? 0.5 : 0.25} />)}
      <line x1={NAME} x2={NAME} y1={0} y2={height} stroke="#000" strokeWidth={0.25} />
      {Array.from({ length: COLUMNS }, (_, column) => (
        <line key={column} x1={GRID + column * CELL} x2={GRID + column * CELL} y1={0} y2={height} stroke="#000" strokeWidth={column === 0 ? 0.5 : 0.25} />
      ))}
      <rect x={0} y={0} width={WIDTH} height={height} fill="none" stroke="#000" strokeWidth={0.6} />
      {names.map((name, row) => name === "" ? null : <FitText key={row} x={1.5} y={middle(row) + 1.05} width={NAME - 2.5} size={2.9}>{name}</FitText>)}
      <g textAnchor="middle" fontSize={3.3} fontWeight={700}>
        {block.service.map((mark) => <text key={mark.row} x={NAME + SERVICE / 2} y={middle(mark.row) + 1.2}>{mark.text}</text>)}
        {block.columns.flatMap((marks, column) => marks.map((mark) => (
          <text key={`${column}-${mark.row}`} x={GRID + (column + 0.5) * CELL} y={middle(mark.row) + 1.2}>{mark.text}</text>
        )))}
      </g>
      {block.final === null ? null : (
        <g aria-label={`Skor akhir ${block.final.home}-${block.final.away}`}>
          <circle cx={GRID + (block.final.column + 1) * CELL} cy={height / 2} r={radius} fill="#fff" stroke="#000" strokeWidth={0.45} />
          <line x1={GRID + (block.final.column + 1) * CELL - radius * 0.7} x2={GRID + (block.final.column + 1) * CELL + radius * 0.7} y1={height / 2 + radius * 0.7} y2={height / 2 - radius * 0.7} stroke="#000" strokeWidth={0.45} />
          <g textAnchor="middle" fontSize={4.4} fontWeight={700}>
            <text x={GRID + (block.final.column + 1) * CELL - radius * 0.4} y={height / 2 - radius * 0.1}>{block.final.home}</text>
            <text x={GRID + (block.final.column + 1) * CELL + radius * 0.4} y={height / 2 + radius * 0.55}>{block.final.away}</text>
          </g>
        </g>
      )}
    </svg>
  );
}
