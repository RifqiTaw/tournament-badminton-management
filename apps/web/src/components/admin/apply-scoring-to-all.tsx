"use client";

import type { ApplyScoringResult, TournamentConfiguration } from "@tournament/contracts";
import { useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback } from "@/components/admin/feedback";
import { Button } from "@/components/ui/button";
import { useAdminMutation } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";

/** "3 gim (best of), 15 poin, selisih 2, maksimal 21". */
export function scoringSummary(scoring: TournamentConfiguration["scoring"]): string {
  const cap = (value: number | null) => (value === null ? "tanpa batas" : `maksimal ${value}`);
  const base = `${scoring.bestOf} gim (best of), ${scoring.pointsToWin} poin, selisih ${scoring.winBy}, ${cap(scoring.maxPoints)}`;
  const deciding = scoring.decidingSetRules;
  return deciding === null ? base : `${base}; gim penentuan ${deciding.pointsToWin} poin, ${cap(deciding.maxPoints)}`;
}

/**
 * Copies this category's saved scoring rules to every other category, so a draw with
 * many categories is set up once.
 */
export function ApplyScoringToAll({
  api,
  categoryId,
  configuration,
  ready,
}: {
  api: ApiClient;
  categoryId: string;
  configuration: TournamentConfiguration;
  /** False while this category has unsaved (or never saved) rules. */
  ready: boolean;
}) {
  const mutation = useAdminMutation();
  const [result, setResult] = useState<ApplyScoringResult | null>(null);
  const rounds = configuration.knockout.roundOverrides.length;

  async function apply() {
    setResult(null);
    const done = await mutation.run(() => adminApi.categories.applyScoringToAll(api, categoryId), "");
    if (done) setResult(done);
  }

  return (
    <div className="space-y-3 border-t border-brand-200 pt-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-slate-900">Terapkan aturan skor ke semua kategori</p>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            Menyalin {scoringSummary(configuration.scoring)} ke kategori lain di turnamen ini. Format, grup, dan bagan tiap
            kategori tidak diubah.
          </p>
          {!ready ? <p className="mt-1 text-xs text-amber-800">Simpan pengaturan kategori ini dulu.</p> : null}
        </div>
        {ready ? (
          <ConfirmAction
            label="Terapkan ke semua"
            title="Terapkan aturan skor ke semua kategori?"
            description={`Semua kategori lain akan memakai: ${scoringSummary(configuration.scoring)}. ${rounds > 0 ? `Aturan per babak (${rounds}) ikut disalin.` : "Aturan per babak di kategori lain dikosongkan."} Pertandingan yang sedang atau sudah dimainkan tidak berubah.`}
            pending={mutation.pending}
            onConfirm={apply}
          />
        ) : (
          <Button size="sm" disabled>Terapkan ke semua</Button>
        )}
      </div>
      <Feedback error={mutation.error} />
      {result ? (
        <div role="status" className="rounded-xl border border-brand-200 bg-white p-3 text-sm text-slate-700">
          <p className="font-semibold text-slate-900">
            Diterapkan ke {result.updated.length} kategori
            {result.unchanged.length > 0 ? `, ${result.unchanged.length} sudah sama` : ""}
            {result.skipped.length > 0 ? `, ${result.skipped.length} dilewati` : ""}.
          </p>
          {result.skipped.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-amber-900">
              {result.skipped.map((entry) => <li key={entry.name}>{entry.name}: {entry.reason}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
