"use client";

import type { AdminMatchDetail } from "@tournament/contracts";
import { PencilLine } from "lucide-react";
import { useState } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { adminApi } from "@/lib/api/admin";
import { setWinner, setsToWin } from "@/lib/scorer/local-rules";

type Draft = { home: string; away: string };

/** The typed scores as games, or why they cannot be saved yet. */
function readGames(drafts: readonly Draft[], rules: AdminMatchDetail["scoringRules"]) {
  const filled = drafts.map((draft) => draft.home !== "" || draft.away !== "");
  const count = filled.lastIndexOf(true) + 1;
  const games: { setNumber: number; homeScore: number; awayScore: number }[] = [];
  const won = { HOME: 0, AWAY: 0 };
  for (let index = 0; index < count; index += 1) {
    const { home, away } = drafts[index]!;
    const setNumber = index + 1;
    if (home === "" || away === "") return { problem: `Isi kedua skor gim ${setNumber}.` };
    if (won.HOME >= setsToWin(rules) || won.AWAY >= setsToWin(rules)) {
      return { problem: `Pertandingan sudah selesai sebelum gim ${setNumber}. Kosongkan gim itu.` };
    }
    const winner = setWinner(setNumber, Number(home), Number(away), rules);
    if (winner === null) return { problem: `Skor gim ${setNumber} belum menentukan pemenang.` };
    won[winner] += 1;
    games.push({ setNumber, homeScore: Number(home), awayScore: Number(away) });
  }
  const side = won.HOME >= setsToWin(rules) ? ("HOME" as const) : won.AWAY >= setsToWin(rules) ? ("AWAY" as const) : null;
  if (side === null) return { problem: "Skor belum menentukan pemenang pertandingan." };
  return { games, won, side };
}

/** Puts right the score of a finished match, e.g. after a wrong tap by the umpire. */
export function ResultCorrection({
  match,
  home,
  away,
  onCorrected,
}: {
  match: AdminMatchDetail;
  home: string;
  away: string;
  onCorrected: (match: AdminMatchDetail) => void;
}) {
  const { api } = useAuth();
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  function toggle(next: boolean) {
    setOpen(next);
    if (!next) return;
    setDrafts(
      Array.from({ length: match.scoringRules.bestOf }, (_, index) => {
        const set = match.sets.find((candidate) => candidate.setNumber === index + 1);
        return { home: set ? String(set.homeScore) : "", away: set ? String(set.awayScore) : "" };
      }),
    );
    setReason("");
    setFailure(null);
  }

  const result = readGames(drafts, match.scoringRules);
  const unchanged =
    result.games !== undefined &&
    result.games.length === match.sets.length &&
    result.games.every((game) =>
      match.sets.some((set) => set.setNumber === game.setNumber && set.homeScore === game.homeScore && set.awayScore === game.awayScore),
    );
  const winnerId = result.side === "HOME" ? match.homeTeamId : match.awayTeamId;

  async function save() {
    if (!result.games) return;
    setPending(true);
    setFailure(null);
    try {
      onCorrected(await adminApi.matches.correct(api, match.id, { sets: result.games, resultType: "NORMAL", reason }));
      setOpen(false);
    } catch (cause) {
      setFailure(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  const type = (index: number, side: keyof Draft, value: string) =>
    setDrafts((current) =>
      current.map((draft, at) => (at === index ? { ...draft, [side]: value.replace(/\D/g, "").slice(0, 2) } : draft)),
    );

  return (
    <Dialog open={open} onOpenChange={toggle}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <PencilLine aria-hidden="true" className="size-4" />
          Koreksi hasil
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Koreksi hasil pertandingan</DialogTitle>
          <DialogDescription>
            Isi skor akhir yang benar. Koreksi dan alasannya dicatat di log. Urutan poin gim yang diubah di
            scoresheet jadi kosong, diisi tangan.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="grid grid-cols-[4rem_minmax(0,1fr)_minmax(0,1fr)] items-end gap-2 text-xs font-semibold text-slate-600">
            <span />
            <span className="break-words">{home}</span>
            <span className="break-words">{away}</span>
          </div>
          {drafts.map((draft, index) => (
            <div key={index} className="grid grid-cols-[4rem_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2">
              <span className="text-sm font-semibold">Gim {index + 1}</span>
              <Input aria-label={`Gim ${index + 1} ${home}`} inputMode="numeric" value={draft.home} onChange={(event) => type(index, "home", event.target.value)} />
              <Input aria-label={`Gim ${index + 1} ${away}`} inputMode="numeric" value={draft.away} onChange={(event) => type(index, "away", event.target.value)} />
            </div>
          ))}
        </div>
        {result.games ? (
          <p role="status" className="rounded-lg bg-slate-50 p-3 text-sm">
            Pemenang: <strong>{result.side === "HOME" ? home : away}</strong> ({result.won.HOME}–{result.won.AWAY})
            {winnerId !== match.winnerTeamId ? <span className="font-semibold text-amber-700"> · pemenang berubah</span> : null}
          </p>
        ) : (
          <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{result.problem}</p>
        )}
        <Textarea aria-label="Alasan koreksi" placeholder="Alasan koreksi, mis. wasit salah ketuk" value={reason} onChange={(event) => setReason(event.target.value)} />
        {failure ? <p role="alert" className="text-sm text-red-700">{failure}</p> : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={pending}>Batal</Button>
          </DialogClose>
          <Button disabled={pending || !result.games || unchanged || reason.trim().length < 3} onClick={() => void save()}>
            {pending ? "Menyimpan…" : "Simpan koreksi"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
