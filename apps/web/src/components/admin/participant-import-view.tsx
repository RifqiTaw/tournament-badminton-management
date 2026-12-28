"use client";

import type { ParticipantImportPlan } from "@tournament/contracts";
import { CheckCircle2, Settings2, TriangleAlert, Upload, UsersRound } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { TournamentPicker } from "@/components/admin/tournament-picker";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { cn } from "@/lib/utils";

const ACTION: Record<ParticipantImportPlan["categories"][number]["action"], { label: string; tone: string }> = {
  CREATE: { label: "Kategori baru", tone: "bg-brand-50 text-brand-800" },
  UPDATE: { label: "Kategori ada", tone: "bg-sky-50 text-sky-800" },
  LOCKED: { label: "Sudah diundi", tone: "bg-slate-100 text-slate-600" },
  BLOCKED: { label: "Tidak bisa", tone: "bg-amber-100 text-amber-900" },
};

const ACCEPTED = [".xlsx", ".xls", ".csv", ".tsv", ".txt", ".xml", ".htm", ".html"];
/** The API takes about 1 MB of base64, which is about 700 KB of file. */
const MAX_BYTES = 700 * 1024;

/** The file's bytes as base64 (a data URL without its "data:…;base64," prefix). */
function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("File tidak bisa dibaca"));
    reader.readAsDataURL(file);
  });
}

export function ParticipantImportView() {
  const tournamentId = useSearchParams().get("tournamentId");
  return (
    <>
      <PageHeading
        eyebrow="Persiapan turnamen"
        title="Impor peserta (drawing)"
        description="Masukkan daftar peserta per kategori dari file drawing PBSI. Pemain, kategori, tim, dan unggulannya dibuat sekaligus."
      />
      {tournamentId ? (
        <ParticipantImportWorkspace tournamentId={tournamentId} />
      ) : (
        <TournamentPicker
          description="Pilih turnamen yang pesertanya akan diimpor."
          linkFor={(id) => `/admin/participant-import?tournamentId=${id}`}
        />
      )}
    </>
  );
}

export function ParticipantImportWorkspace({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const tournament = useAdminResource(() => adminApi.tournaments.get(api, tournamentId), [api, tournamentId]);
  const mutation = useAdminMutation();
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [plan, setPlan] = useState<ParticipantImportPlan | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);

  async function choose(chosen: File | undefined) {
    if (!chosen) return;
    const extension = /\.[^.]+$/.exec(chosen.name)?.[0]?.toLowerCase() ?? "";
    const problem =
      chosen.size === 0
        ? "File kosong (0 byte). Simpan ulang file drawing lalu pilih lagi."
        : chosen.size > MAX_BYTES
          ? `File terlalu besar (${Math.round(chosen.size / 1024)} KB, maksimal ${Math.round(MAX_BYTES / 1024)} KB).`
          : !ACCEPTED.includes(extension)
            ? `File ${extension || "tanpa ekstensi"} tidak didukung. Gunakan file Excel (.xlsx atau .xls).`
            : null;
    setPlan(null);
    if (problem) {
      setFile(null);
      setFileProblem(problem);
      return;
    }
    setFileProblem(null);
    const next = { name: chosen.name, base64: await toBase64(chosen) };
    setFile(next);
    const result = await mutation.run(() => adminApi.participantImport.preview(api, tournamentId, { fileName: next.name, fileBase64: next.base64 }), "");
    if (result) setPlan(result);
  }

  async function save() {
    if (!file) return;
    const result = await mutation.run(
      () => adminApi.participantImport.commit(api, tournamentId, { fileName: file.name, fileBase64: file.base64 }),
      "Peserta diimpor.",
    );
    if (result) setPlan(result);
  }

  if (!tournament.data)
    return tournament.error ? <ErrorState description={errorMessage(tournament.error)} /> : <LoadingState label="Memuat turnamen…" />;

  const totals = plan
    ? plan.categories.reduce(
        (sum, category) => ({
          teams: sum.teams + category.teamsToCreate,
          unchanged: sum.unchanged + category.unchanged,
          created: sum.created + (category.action === "CREATE" ? 1 : 0),
        }),
        { teams: 0, unchanged: 0, created: 0 },
      )
    : null;
  const nothingToDo = plan !== null && totals !== null && totals.teams === 0 && totals.created === 0 && plan.categories.every((category) => category.seeded === 0);

  return (
    <div className="space-y-5">
      <Card className="rounded-3xl shadow-sm">
        <CardContent className="space-y-4 p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
              <UsersRound aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-slate-900">{tournament.data.name}</h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                Unggah file drawing: <strong>satu sheet per kategori</strong> (misalnya <code>TPA - Main Draw</code>). Kode
                sebelum tanda &quot;-&quot; menjadi kode kategori, sehingga jadwal PBSI nanti langsung cocok. Impor ulang aman:
                pemain dikenali dari Member ID (atau nama dan klub bila kosong), dan yang sudah terdaftar tidak digandakan.
              </p>
            </div>
          </div>
          <label className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-brand-300 bg-brand-50/50 px-4 py-3 text-sm font-semibold text-brand-800 hover:bg-brand-50">
            <Upload aria-hidden="true" className="size-4" />
            {file ? `Ganti file (${file.name})` : "Pilih file drawing peserta (.xlsx)"}
            <input
              type="file"
              accept={ACCEPTED.join(",")}
              className="sr-only"
              aria-label="File drawing peserta"
              onChange={(event) => {
                void choose(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </label>
          {mutation.pending ? <p className="text-sm text-slate-500">Membaca file…</p> : null}
          {fileProblem || (mutation.error && !plan) ? (
            <div role="alert" className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              <p className="font-semibold">File belum bisa diimpor</p>
              <p className="leading-relaxed">{fileProblem ?? mutation.error}</p>
            </div>
          ) : (
            <Feedback error={mutation.error} />
          )}
          <details className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            <summary className="cursor-pointer font-semibold">Syarat file</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 leading-relaxed">
              <li>Setiap sheet punya baris judul kolom dengan <strong>Name</strong> (atau Nama). Kolom lain dipakai bila ada: <strong>No.</strong>, <strong>Gender</strong>, <strong>DOB</strong>, <strong>Member ID</strong>, <strong>Club</strong>, <strong>seed</strong>.</li>
              <li>Ganda: pasangan ditulis di baris berikutnya dengan kolom No. kosong.</li>
              <li>Beregu: buat dulu kategori beregu dengan kode yang sama dengan nama sheet (misalnya <code>BEREGU</code>). Satu No. adalah satu tim, <strong>Club</strong> menjadi nama skuadnya, dan anggota lain ditulis di baris berikutnya dengan kolom No. kosong.</li>
              <li>Kategori tunggal atau ganda yang belum ada dibuat dengan nama sama dengan kodenya; nama, format, dan aturannya bisa diubah setelahnya.</li>
              <li>Tidak ada yang dihapus: peserta yang ada di aplikasi tetapi tidak ada di file dibiarkan.</li>
            </ul>
          </details>
        </CardContent>
      </Card>

      {plan?.saved ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm text-brand-900">
          <p className="flex items-center gap-2">
            <CheckCircle2 aria-hidden="true" className="size-5" />
            Tersimpan: {totals?.teams ?? 0} tim baru, {plan.playersToCreate} pemain baru, {totals?.created ?? 0} kategori baru.
          </p>
          <Button asChild size="sm">
            <Link href={`/admin/tournaments/${tournamentId}/categories`}>
              <Settings2 aria-hidden="true" className="size-4" />
              Atur format & aturan kategori
            </Link>
          </Button>
        </div>
      ) : null}

      {plan ? (
        <>
          {plan.categories.filter((category) => category.needsTeamCategory).map((category) => (
            <div key={category.code} role="alert" className="flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
                <div>
                  <p className="font-semibold">Buat kategori beregu dulu</p>
                  {category.notes.map((note) => <p key={note} className="mt-1 leading-relaxed">{note}</p>)}
                </div>
              </div>
              <Button asChild size="sm" className="shrink-0">
                <Link href={`/admin/tournaments/${tournamentId}/categories`}>
                  <Settings2 aria-hidden="true" className="size-4" />
                  Buat kategori
                </Link>
              </Button>
            </div>
          ))}
          <section className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-slate-900">{plan.categories.length} kategori</span>
            <Badge variant="outline" className="border-0 bg-brand-50 text-brand-800">{totals?.teams ?? 0} tim baru</Badge>
            <Badge variant="outline" className="border-0 bg-slate-100 text-slate-600">{totals?.unchanged ?? 0} sudah terdaftar</Badge>
            <Badge variant="outline" className="border-0 bg-brand-50 text-brand-800">{plan.playersToCreate} pemain baru</Badge>
            <Badge variant="outline" className="border-0 bg-slate-100 text-slate-600">{plan.playersMatched} pemain dikenali</Badge>
            {plan.skipped.length > 0 ? (
              <Badge variant="outline" className="border-0 bg-amber-100 text-amber-900">{plan.skipped.length} baris dilewati</Badge>
            ) : null}
          </section>

          {plan.skipped.length > 0 ? (
            <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-semibold">Baris yang dilewati</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {plan.skipped.map((problem) => (
                  <li key={`${problem.sheet}-${problem.row}`}>
                    <span className="font-medium">{problem.sheet}, baris {problem.row}:</span> {problem.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {plan.warnings.length > 0 ? (
            <details className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <summary className="cursor-pointer font-semibold">{plan.warnings.length} catatan</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {plan.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            </details>
          ) : null}

          <Card className="rounded-3xl shadow-sm">
            <CardContent className="space-y-3 p-5 sm:p-6">
              <h3 className="font-semibold text-slate-900">Kategori</h3>
              <ul className="divide-y divide-slate-100">
                {plan.categories.map((category) => (
                  <li key={category.code} className="space-y-1 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{category.code}</span>
                      {category.categoryName !== category.code ? <span className="text-sm text-slate-600">→ {category.categoryName}</span> : null}
                      <Badge variant="outline" className={cn("border-0", ACTION[category.action].tone)}>{ACTION[category.action].label}</Badge>
                      <span className="text-xs text-slate-500">{category.competitionMode === "TEAM" ? "Beregu" : category.discipline === "DOUBLES" ? "Ganda" : "Tunggal"} · {category.sheets.join(", ")}</span>
                    </div>
                    <p className="text-sm text-slate-600">
                      {category.entries} {category.competitionMode === "TEAM" ? "skuad" : "peserta"} di file
                      {category.teamsToCreate > 0 ? ` · ${category.teamsToCreate} tim baru` : ""}
                      {category.unchanged > 0 ? ` · ${category.unchanged} sudah terdaftar` : ""}
                      {category.seeded > 0 ? ` · ${category.seeded} unggulan` : ""}
                    </p>
                    {category.notes.length > 0 && !category.needsTeamCategory ? (
                      <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-900">
                        {category.notes.map((note) => <li key={note}>{note}</li>)}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          {!plan.saved ? (
            <div className="flex flex-col gap-3 rounded-2xl border border-brand-200 bg-brand-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-brand-900">
                {nothingToDo
                  ? plan.skipped.length > 0 || plan.categories.some((category) => category.action === "BLOCKED")
                    ? "Belum ada yang bisa disimpan. Periksa catatan di atas."
                    : "Semua peserta di file sudah terdaftar; tidak ada yang perlu disimpan."
                  : `Siap disimpan: ${totals?.teams ?? 0} tim baru dan ${plan.playersToCreate} pemain baru${totals && totals.created > 0 ? `, ${totals.created} kategori baru` : ""}.`}
              </p>
              {nothingToDo ? (
                <Button size="sm" disabled>Simpan peserta</Button>
              ) : (
                <ConfirmAction
                  label="Simpan peserta"
                  title="Simpan peserta dari file ini?"
                  description="Pemain, kategori yang belum ada, tim (langsung terkonfirmasi), dan unggulannya dibuat. Tidak ada peserta yang dihapus."
                  pending={mutation.pending}
                  onConfirm={save}
                />
              )}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
