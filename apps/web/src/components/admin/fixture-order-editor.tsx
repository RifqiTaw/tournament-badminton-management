"use client";

import type { Group, MatchSummary } from "@tournament/contracts";
import { AlertTriangle, ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, ListOrdered, RotateCcw, Save } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Feedback } from "@/components/admin/feedback";
import { Button } from "@/components/ui/button";
import { useAdminMutation } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";

const byPlayOrder = (a: MatchSummary, b: MatchSummary) => (a.matchNumber ?? 0) - (b.matchNumber ?? 0);

/**
 * Manual "Urutan jadwal grup": the organiser sets the order group fixtures are played
 * in. Auto-scheduling books courts in this order, so it decides who plays first. Who
 * meets whom is fixed by the round robin; only the order moves.
 */
export function FixtureOrderEditor({
  api,
  stageId,
  matches,
  groups,
  teamNames,
  onSaved,
}: {
  api: ApiClient;
  stageId: string;
  matches: MatchSummary[];
  groups: Group[];
  teamNames: Map<string, string>;
  onSaved: () => Promise<unknown>;
}) {
  const mutation = useAdminMutation();
  const saved = useMemo(() => [...matches].sort(byPlayOrder).map((match) => match.id), [matches]);
  const [order, setOrder] = useState<string[]>(saved);
  // A save or a change elsewhere reloads the fixtures; start again from what is stored.
  useEffect(() => setOrder(saved), [saved]);

  const byId = new Map(matches.map((match) => [match.id, match]));
  const groupOf = new Map(groups.map((group) => [group.id, group]));
  const changed = order.some((id, index) => id !== saved[index]);
  const name = (teamId: string | null) => teamNames.get(teamId ?? "") ?? "Belum ditentukan";
  const teamsOf = (id: string | undefined) => {
    const match = id === undefined ? undefined : byId.get(id);
    return [match?.homeTeamId, match?.awayTeamId].filter((teamId): teamId is string => !!teamId);
  };

  function move(from: number, to: number) {
    if (to < 0 || to >= order.length || from === to) return;
    setOrder((current) => {
      const next = [...current];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item!);
      return next;
    });
  }

  function roundByRound() {
    setOrder(
      [...matches]
        .sort(
          (a, b) =>
            a.roundNumber - b.roundNumber ||
            (groupOf.get(a.groupId ?? "")?.displayOrder ?? 0) - (groupOf.get(b.groupId ?? "")?.displayOrder ?? 0) ||
            byPlayOrder(a, b),
        )
        .map((match) => match.id),
    );
  }

  async function save() {
    const result = await mutation.run(
      () => adminApi.stages.reorderFixtures(api, stageId, order),
      "Urutan pertandingan disimpan. Jadwal otomatis akan mengikuti urutan ini.",
    );
    if (result) await onSaved();
  }

  return (
    <section aria-labelledby="fixture-order-title" className="space-y-3 rounded-2xl border border-brand-200 bg-brand-50/40 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id="fixture-order-title" className="flex items-center gap-2 font-semibold text-slate-900">
            <ListOrdered aria-hidden="true" className="size-5 text-brand-700" />
            Urutan pertandingan (manual)
          </h3>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            Atur pertandingan mana yang dimainkan lebih dulu. Lawan setiap tim sudah pasti; yang
            diatur hanya urutannya. Jadwal otomatis memasang lapangan dan jam sesuai urutan ini.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" className="bg-white" onClick={roundByRound}>
            <RotateCcw aria-hidden="true" className="size-4" />
            Urutkan per putaran
          </Button>
          <Button type="button" size="sm" disabled={!changed || mutation.pending} onClick={() => void save()}>
            <Save aria-hidden="true" className="size-4" />
            {mutation.pending ? "Menyimpan…" : "Simpan urutan"}
          </Button>
        </div>
      </div>
      <Feedback error={mutation.error} />
      <ol className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
        {order.map((id, index) => {
          const match = byId.get(id);
          if (!match) return null;
          // A team playing two fixtures in a row gets no rest, and with several courts
          // may even be booked twice at once.
          const own = teamsOf(id);
          const backToBack = [order[index - 1], order[index + 1]].some((neighbour) => teamsOf(neighbour).some((teamId) => own.includes(teamId)));
          return (
            <li key={id} className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 text-sm">
              <span className="text-center font-bold tabular-nums text-slate-500">{index + 1}</span>
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">
                  {name(match.homeTeamId)} <span className="text-xs font-normal text-slate-400">vs</span> {name(match.awayTeamId)}
                </p>
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                  <span>{groupOf.get(match.groupId ?? "")?.name ?? "Grup"} · {match.roundLabel}</span>
                  {backToBack ? (
                    <span className="inline-flex items-center gap-1 text-amber-700">
                      <AlertTriangle aria-hidden="true" className="size-3" />
                      Tim main berturut-turut
                    </span>
                  ) : null}
                </p>
              </div>
              <div className="flex gap-1">
                <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Pindah pertandingan ${index + 1} ke paling atas`} disabled={index === 0} onClick={() => move(index, 0)}>
                  <ArrowUpToLine className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Naikkan pertandingan ${index + 1}`} disabled={index === 0} onClick={() => move(index, index - 1)}>
                  <ArrowUp className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Turunkan pertandingan ${index + 1}`} disabled={index === order.length - 1} onClick={() => move(index, index + 1)}>
                  <ArrowDown className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Pindah pertandingan ${index + 1} ke paling bawah`} disabled={index === order.length - 1} onClick={() => move(index, order.length - 1)}>
                  <ArrowDownToLine className="size-4" />
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
