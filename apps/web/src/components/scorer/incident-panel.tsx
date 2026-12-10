"use client";

import type { MatchIncident, MatchIncidentKind, ScorerMatch } from "@tournament/contracts";
import { HeartPulse, PauseCircle, PlayCircle, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { incidentKindLabel } from "@/lib/labels";
import type { Side } from "@/lib/scorer/local-rules";
import { cn } from "@/lib/utils";

type PlayerKind = "WARNING" | "FAULT" | "DISQUALIFICATION" | "INJURY";

const CARD_COLOR: Partial<Record<MatchIncidentKind, string>> = {
  WARNING: "bg-yellow-400",
  FAULT: "bg-red-600",
  DISQUALIFICATION: "bg-slate-950",
};

/** What noting it does, said before it is confirmed. */
function consequence(kind: PlayerKind, gameRunning: boolean): string {
  switch (kind) {
    case "WARNING":
      return "Peringatan. Skor tidak berubah.";
    case "FAULT":
      return gameRunning
        ? "Lawan langsung mendapat 1 poin dan servis."
        : "Gim sedang tidak berjalan, jadi poin lawan tidak ditambahkan otomatis.";
    case "DISQUALIFICATION":
      return "Pertandingan langsung selesai dan lawan menang. Hanya atas keputusan referee.";
    case "INJURY":
      return "Dicatat saja. Jika perlu bantuan, panggil referee dengan alasan cedera.";
  }
}

/** Play is stopped when the last stoppage noted has not been followed by a resume. */
export function suspensionOf(incidents: readonly MatchIncident[] | undefined): MatchIncident | null {
  const last = (incidents ?? []).filter((incident) => incident.kind === "SUSPENSION" || incident.kind === "RESUME").at(-1);
  return last?.kind === "SUSPENSION" ? last : null;
}

function IncidentIcon({ kind, className }: { kind: MatchIncidentKind; className?: string }) {
  const color = CARD_COLOR[kind];
  if (color) return <span aria-hidden="true" className={cn("h-5 w-3.5 shrink-0 rounded-sm ring-1 ring-black/10", color, className)} />;
  const Icon = kind === "INJURY" ? HeartPulse : kind === "RESUME" ? PlayCircle : PauseCircle;
  return <Icon aria-hidden="true" className={cn("size-5 shrink-0", kind === "INJURY" ? "text-red-600" : "text-slate-600", className)} />;
}

/** "Gim 2 · 11–8": the score at which the incident was noted. */
const incidentMoment = (incident: MatchIncident) =>
  incident.setNumber === null ? "Antar gim" : `Gim ${incident.setNumber} · ${incident.homeScore}–${incident.awayScore}`;

export function IncidentList({ incidents, onRemove }: { incidents: readonly MatchIncident[]; onRemove?: (id: string) => void }) {
  return (
    <ul aria-label="Catatan kartu dan kejadian" className="divide-y divide-slate-100 rounded-xl border border-slate-200">
      {incidents.map((incident) => (
        <li key={incident.id} className="flex items-center gap-3 px-3 py-2 text-sm">
          <IncidentIcon kind={incident.kind} />
          <span className="min-w-0 flex-1">
            <span className="block break-words font-semibold text-slate-900">
              {incidentKindLabel[incident.kind]}
              {incident.playerName ? <> · {incident.playerName}</> : null}
            </span>
            <span className="block text-xs tabular-nums text-slate-500">
              {incidentMoment(incident)} · {new Date(incident.occurredAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}
            </span>
          </span>
          {onRemove ? (
            <button
              type="button"
              aria-label={`Hapus ${incidentKindLabel[incident.kind]}${incident.playerName ? ` ${incident.playerName}` : ""}`}
              onClick={() => onRemove(incident.id)}
              className="grid size-10 shrink-0 place-items-center rounded-lg text-slate-500 active:scale-95"
            >
              <Trash2 aria-hidden="true" className="size-4" />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Cards and incidents, in the referee dialog: pick what, then the player, then confirm. */
export function IncidentPanel({
  match,
  gameRunning,
  canDisqualify,
  onRecord,
  onDisqualify,
  onRemove,
  onDone,
}: {
  match: ScorerMatch;
  /** A game is being played and not yet won, so a red card's point can be given. */
  gameRunning: boolean;
  /** A black card ends the match on the server, after this phone's scores have reached it. */
  canDisqualify: boolean;
  onRecord: (kind: Exclude<MatchIncidentKind, "DISQUALIFICATION">, side: Side | null, playerName: string | null) => void;
  onDisqualify: (side: Side, playerName: string) => void;
  onRemove: (id: string) => void;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<PlayerKind | null>(null);
  const [player, setPlayer] = useState<{ side: Side; index: number; name: string } | null>(null);
  const incidents = match.incidents ?? [];
  const suspended = suspensionOf(incidents) !== null;
  const sides = (["HOME", "AWAY"] as const).map((side) => {
    const team = (side === "HOME" ? match.context.homeTeam : match.context.awayTeam)?.displayName ?? (side === "HOME" ? "Kandang" : "Tamu");
    const names = side === "HOME" ? match.context.players?.home : match.context.players?.away;
    return { side, team, names: names?.length ? names : [team] };
  });

  if (kind !== null) {
    const blocked = kind === "DISQUALIFICATION" && !canDisqualify;
    return (
      <section aria-label={incidentKindLabel[kind]} className="mt-5 space-y-3 border-t border-slate-200 pt-4">
        <h3 className="flex items-center gap-2 font-bold text-slate-900">
          <IncidentIcon kind={kind} />
          {incidentKindLabel[kind]}: pilih pemain
        </h3>
        <div className="grid grid-cols-2 gap-2">
          {sides.map(({ side, team, names }) => (
            <div key={side} className="min-w-0 space-y-2">
              <p className="break-words text-xs font-semibold text-slate-500">{team}</p>
              {names.map((name, index) => {
                const chosen = player?.side === side && player.index === index;
                return (
                  <Button
                    key={index}
                    variant={chosen ? "default" : "outline"}
                    aria-pressed={chosen}
                    className="h-auto min-h-12 w-full whitespace-normal break-words"
                    onClick={() => setPlayer({ side, index, name })}
                  >
                    {name}
                  </Button>
                );
              })}
            </div>
          ))}
        </div>
        <p className="text-sm text-slate-600">{consequence(kind, gameRunning)}</p>
        {blocked ? <p role="alert" className="text-sm text-amber-800">Tunggu sampai semua skor di HP ini tersinkron ke server.</p> : null}
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="min-h-12" onClick={() => { setKind(null); setPlayer(null); }}>
            Kembali
          </Button>
          <Button
            className="h-auto min-h-12 whitespace-normal"
            variant={kind === "DISQUALIFICATION" || kind === "FAULT" ? "destructive" : "default"}
            disabled={player === null || blocked}
            onClick={() => {
              if (player === null) return;
              if (kind === "DISQUALIFICATION") onDisqualify(player.side, player.name);
              else onRecord(kind, player.side, player.name);
              onDone();
            }}
          >
            {kind === "DISQUALIFICATION" ? "Diskualifikasi" : `Catat ${incidentKindLabel[kind].toLowerCase()}`}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Kartu dan kejadian" className="mt-5 space-y-3 border-t border-slate-200 pt-4">
      <h3 className="font-bold text-slate-900">Kartu dan kejadian</h3>
      <div className="grid grid-cols-2 gap-2">
        {(["WARNING", "FAULT", "DISQUALIFICATION", "INJURY"] as const).map((option) => (
          <Button key={option} variant="outline" className="h-auto min-h-12 justify-start gap-2 whitespace-normal text-left text-base" onClick={() => setKind(option)}>
            <IncidentIcon kind={option} />
            {incidentKindLabel[option]}
          </Button>
        ))}
        <Button
          variant="outline"
          className="col-span-2 h-auto min-h-12 justify-start gap-2 whitespace-normal text-left text-base"
          onClick={() => {
            onRecord(suspended ? "RESUME" : "SUSPENSION", null, null);
            onDone();
          }}
        >
          <IncidentIcon kind={suspended ? "RESUME" : "SUSPENSION"} />
          {suspended ? "Lanjutkan laga" : "Hentikan laga sementara"}
        </Button>
      </div>
      {incidents.length > 0 ? (
        <>
          <IncidentList incidents={incidents} onRemove={onRemove} />
          <p className="text-xs text-slate-500">Menghapus kartu merah tidak mengurangi poin lawan. Kurangi sendiri dengan tombol &quot;−1&quot;.</p>
        </>
      ) : null}
    </section>
  );
}

/** Play is stopped: how long, and the way on. */
export function SuspensionBanner({ since, onResume }: { since: string; onResume: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return (
    <section aria-label="Laga dihentikan" className="flex items-center gap-3 rounded-2xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-amber-950">
      <PauseCircle aria-hidden="true" className="size-6 shrink-0" />
      <div className="min-w-0 flex-1 font-bold">
        <p>Laga dihentikan</p>
        <p className="text-sm font-semibold tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>
      </div>
      <Button className="min-h-12 rounded-xl" onClick={onResume}>
        Lanjutkan
      </Button>
    </section>
  );
}
