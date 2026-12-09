"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface WalkoverMatch {
  homeTeamId: string | null;
  awayTeamId: string | null;
  context: {
    homeTeam: { displayName: string } | null;
    awayTeam: { displayName: string } | null;
  };
}

/**
 * "WO" at the match desk: a side that never came to court loses by walkover, so the
 * referee need not go on court. The court phone then shows the result as usual.
 */
export function DeskWalkover({
  match,
  pending,
  className,
  onConfirm,
}: {
  match: WalkoverMatch;
  pending: boolean;
  className?: string;
  /** Called with the team that did not come. */
  onConfirm: (absentTeamId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [absent, setAbsent] = useState<string | null>(null);
  const home = match.context.homeTeam?.displayName ?? "Kandang";
  const away = match.context.awayTeam?.displayName ?? "Tamu";
  const sides = [
    { id: match.homeTeamId, name: home },
    { id: match.awayTeamId, name: away },
  ];
  const absentName = sides.find((side) => side.id === absent)?.name;
  const winnerName = sides.find((side) => side.id !== null && side.id !== absent)?.name;

  if (match.homeTeamId === null || match.awayTeamId === null) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setAbsent(null);
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className={cn("h-8 px-2 text-xs text-red-700 hover:bg-red-50 hover:text-red-800", className)}
          disabled={pending}
          aria-label={`Catat walkover ${home} vs ${away}`}
        >
          WO
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Catat walkover</DialogTitle>
          <DialogDescription>
            Pilih pihak yang <strong>tidak hadir</strong>. Lawannya menang walkover dan pertandingan langsung selesai;
            HP wasit ikut menampilkan hasilnya.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2" role="radiogroup" aria-label="Pihak yang tidak hadir">
          {sides.map((side) => (
            <Button
              key={side.id}
              type="button"
              role="radio"
              aria-checked={absent === side.id}
              variant={absent === side.id ? "destructive" : "outline"}
              className="h-auto min-h-11 whitespace-normal py-2"
              onClick={() => setAbsent(side.id)}
            >
              {side.name}
            </Button>
          ))}
        </div>
        {absentName && winnerName ? (
          <p className="text-sm text-slate-700">
            <strong>{absentName}</strong> tidak hadir, <strong>{winnerName}</strong> menang WO.
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Batal
          </Button>
          <Button
            variant="destructive"
            disabled={pending || absent === null}
            onClick={() => {
              if (absent === null) return;
              setOpen(false);
              void onConfirm(absent);
            }}
          >
            Catat walkover
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
