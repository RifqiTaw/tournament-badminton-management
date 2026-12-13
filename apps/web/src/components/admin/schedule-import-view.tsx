"use client";

import { resolveTimeZone, type ScheduleImportPlan } from "@tournament/contracts";
import { CheckCircle2, FileSpreadsheet, Megaphone, Upload } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { selectClassName } from "@/components/admin/form-field";
import { SearchableSelect } from "@/components/admin/searchable-select";
import { TournamentPicker } from "@/components/admin/tournament-picker";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { dayKeyOf, longDay, timeOf, zoneLabel } from "@/lib/export/competition-export";
import { cn } from "@/lib/utils";

/**
 * Where a name on this page comes from: the PBSI file just read, or this application
 * (categories set up here, teams from TMS sync or registrations). Shown on every pairing so
 * the organiser never mistakes one side for the other.
 */
function SourceTag({ from }: { from: "file" | "app" }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide",
        from === "file" ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900",
      )}
    >
      {from === "file" ? "File PBSI" : "Aplikasi / TMS"}
    </span>
  );
}

const MATCHED_BY: Record<ScheduleImportPlan["events"][number]["matchedBy"], { label: string; tone: string }> = {
  SAVED: { label: "Tersimpan", tone: "bg-slate-100 text-slate-700" },
  AUTO: { label: "Otomatis", tone: "bg-brand-50 text-brand-800" },
  CHOSEN: { label: "Dipilih", tone: "bg-sky-50 text-sky-800" },
  NONE: { label: "Belum dipilih", tone: "bg-amber-100 text-amber-900" },
};

const ACTION: Record<ScheduleImportPlan["matches"][number]["action"], { label: string; tone: string }> = {
  CREATE: { label: "Baru", tone: "bg-brand-50 text-brand-800" },
  UPDATE: { label: "Berubah", tone: "bg-sky-50 text-sky-800" },
  UNCHANGED: { label: "Sama", tone: "bg-slate-100 text-slate-600" },
  LOCKED: { label: "Sudah dimainkan", tone: "bg-slate-100 text-slate-600" },
  BLOCKED: { label: "Menunggu pilihan", tone: "bg-amber-100 text-amber-900" },
};

/** What the importer reads (it checks the content; the name only steers the picker). */
const ACCEPTED = [".xlsx", ".xls", ".csv", ".tsv", ".txt", ".xml", ".htm", ".html"];
/** The API takes about 1 MB of base64, which is about 700 KB of file. */
const MAX_BYTES = 700 * 1024;

const SUMMARY = [
  ["create", "CREATE"],
  ["update", "UPDATE"],
  ["unchanged", "UNCHANGED"],
  ["locked", "LOCKED"],
  ["blocked", "BLOCKED"],
] as const;

const REASON: Record<ScheduleImportPlan["teams"][number]["suggestions"][number]["reason"], string> = {
  PARTNER_CHANGED: "Pasangan berbeda",
  SIMILAR: "Nama mirip",
};

/** The file's bytes as base64 (a data URL without its "data:…;base64," prefix). */
function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("File tidak bisa dibaca"));
    reader.readAsDataURL(file);
  });
}

export function ScheduleImportView() {
  const tournamentId = useSearchParams().get("tournamentId");
  return (
    <>
      <PageHeading
        eyebrow="Operasional turnamen"
        title="Impor jadwal PBSI"
        description="Masukkan urutan main (order of play) dari Tournament Planner. Pertandingan langsung siap dipanggil ke lapangan dan dicatat skornya."
      />
      {tournamentId ? (
        <ImportWorkspace tournamentId={tournamentId} />
      ) : (
        <TournamentPicker
          description="Pilih turnamen yang jadwalnya akan diimpor."
          linkFor={(id) => `/admin/schedule-import?tournamentId=${id}`}
        />
      )}
    </>
  );
}

export function ImportWorkspace({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const tournament = useAdminResource(() => adminApi.tournaments.get(api, tournamentId), [api, tournamentId]);
  const mutation = useAdminMutation();
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [eventMappings, setEventMappings] = useState<Record<string, string>>({});
  const [teamMappings, setTeamMappings] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<ScheduleImportPlan | null>(null);
  const [saved, setSaved] = useState<ScheduleImportPlan | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  // Matches of earlier files the organiser picked to delete when saving; none by default.
  const [removeIds, setRemoveIds] = useState<string[]>([]);

  const timeZone = resolveTimeZone(tournament.data?.timezone);
  const body = (next: { file: { name: string; base64: string }; events: Record<string, string>; teams: Record<string, string> }) => ({
    fileName: next.file.name,
    fileBase64: next.file.base64,
    eventMappings: next.events,
    teamMappings: next.teams,
    // Only what the latest preview still lists can be deleted.
    removeMatchIds: removeIds.filter((id) => plan?.stale.some((match) => match.id === id)),
  });

  async function preview(next: { file: { name: string; base64: string }; events: Record<string, string>; teams: Record<string, string> }) {
    const result = await mutation.run(() => adminApi.scheduleImport.preview(api, tournamentId, body(next)), "");
    if (result) setPlan(result);
  }

  async function choose(file: File | undefined) {
    if (!file) return;
    // Checked here first, so an unusable file is explained before it is sent.
    const extension = /\.[^.]+$/.exec(file.name)?.[0]?.toLowerCase() ?? "";
    const problem =
      file.size === 0
        ? "File kosong (0 byte). Ekspor ulang dari Tournament Planner lalu pilih lagi."
        : file.size > MAX_BYTES
          ? `File terlalu besar (${Math.round(file.size / 1024)} KB, maksimal ${Math.round(MAX_BYTES / 1024)} KB). Ekspor hanya daftar Matches, satu atau beberapa hari.`
          : !ACCEPTED.includes(extension)
            ? `File ${extension || "tanpa ekstensi"} tidak didukung. Gunakan .xlsx, .xls, atau .csv hasil ekspor Matches dari Tournament Planner.`
            : null;
    setSaved(null);
    setPlan(null);
    setEventMappings({});
    setTeamMappings({});
    setRemoveIds([]);
    if (problem) {
      setFile(null);
      setFileProblem(problem);
      return;
    }
    setFileProblem(null);
    const next = { name: file.name, base64: await toBase64(file) };
    setFile(next);
    await preview({ file: next, events: {}, teams: {} });
  }

  function mapEvent(source: string, categoryId: string) {
    const events = { ...eventMappings, [source]: categoryId };
    setEventMappings(events);
    if (file) void preview({ file, events, teams: teamMappings });
  }

  function mapTeam(key: string, teamId: string) {
    const teams = { ...teamMappings, [key]: teamId };
    setTeamMappings(teams);
    if (file) void preview({ file, events: eventMappings, teams });
  }

  async function save() {
    if (!file) return;
    const result = await mutation.run(
      () => adminApi.scheduleImport.commit(api, tournamentId, body({ file, events: eventMappings, teams: teamMappings })),
      "Jadwal diimpor.",
    );
    if (result) {
      setSaved(result);
      setPlan(result);
      setRemoveIds([]);
    }
  }

  function toggleRemove(id: string) {
    setRemoveIds((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
  }

  if (!tournament.data)
    return tournament.error ? <ErrorState description={errorMessage(tournament.error)} /> : <LoadingState label="Memuat turnamen…" />;

  const removing = removeIds.filter((id) => plan?.stale.some((match) => match.id === id)).length;
  const pending = plan?.teams.filter((team) => team.teamId === null || team.matchedBy === "CHOSEN") ?? [];
  const settled = plan?.teams.filter((team) => team.teamId !== null && team.matchedBy !== "CHOSEN") ?? [];
  const range = plan?.file.firstAt && plan.file.lastAt
    ? `${longDay(dayKeyOf(plan.file.firstAt, timeZone))} · ${timeOf(plan.file.firstAt, timeZone)}–${timeOf(plan.file.lastAt, timeZone)} ${zoneLabel(timeZone)}`
    : null;

  return (
    <div className="space-y-5">
      <Card className="rounded-3xl shadow-sm">
        <CardContent className="space-y-4 p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
              <FileSpreadsheet aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-slate-900">{tournament.data.name}</h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                Di Tournament Planner, buka daftar <strong>Matches</strong> hari yang akan dimainkan, lalu ekspor ke
                <strong> Excel atau CSV</strong>. Unggah file itu di sini. Impor ulang file yang sama atau hari berikutnya
                aman: pertandingan dikenali dari event dan nomornya, dan yang sudah dimainkan tidak diubah.
              </p>
            </div>
          </div>
          <label className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-brand-300 bg-brand-50/50 px-4 py-3 text-sm font-semibold text-brand-800 hover:bg-brand-50">
            <Upload aria-hidden="true" className="size-4" />
            {file ? `Ganti file (${file.name})` : "Pilih file order of play (.xlsx, .xls, .csv)"}
            <input
              type="file"
              accept={ACCEPTED.join(",")}
              className="sr-only"
              aria-label="File order of play"
              onChange={(event) => {
                void choose(event.target.files?.[0]);
                // The same file can be picked again after it was fixed.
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
              <li>Format <strong>.xlsx</strong>, <strong>.xls</strong>, <strong>.csv</strong> (koma, titik koma, atau tab), atau tabel HTML/XML hasil simpan Excel; maksimal sekitar 700 KB. PDF tidak bisa dibaca.</li>
              <li>Ada baris judul kolom: <strong>Time</strong>, <strong>Event</strong>, <strong>Nr</strong>, <strong>Round</strong>, <strong>Team 1</strong>, <strong>Team 2</strong> (boleh juga Waktu/Jam, Kategori, No/Partai, Babak, Tim 1, Tim 2). Baris judul turnamen di atasnya boleh ada.</li>
              <li>Setiap pertandingan: Event terisi dan Nr berupa nomor (<code>#1</code> atau <code>1</code>).</li>
              <li>Jam: <code>Sat 28/02/2026 09:00</code>, atau <code>09:00</code> dengan tanggal di nama sheet/judul (<code>Saturday 28 Feb 2026</code>).</li>
              <li>Tim: <code>Nama+Nama (Klub)[unggulan]</code>. Kosong berarti belum ditentukan; <code>Bye</code> dilewati.</li>
            </ul>
          </details>
        </CardContent>
      </Card>

      {saved ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm text-brand-900">
          <p className="flex items-center gap-2">
            <CheckCircle2 aria-hidden="true" className="size-5" />
            {saved.summary.create} pertandingan baru, {saved.summary.update} diperbarui, {saved.summary.unchanged} tetap
            {saved.removed > 0 ? `, ${saved.removed} partai lama dihapus` : ""}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <Link
                href={`/admin/call-desk?tournamentId=${tournamentId}${saved.file.firstAt ? `&day=${dayKeyOf(saved.file.firstAt, timeZone)}` : ""}`}
              >
                <Megaphone aria-hidden="true" className="size-4" />
                Buka meja panggil
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline" className="bg-white">
              {/* Straight to the imported day. */}
              <Link
                href={`/admin/matches?tournamentId=${tournamentId}${saved.file.firstAt ? `&day=${dayKeyOf(saved.file.firstAt, timeZone)}` : ""}`}
              >
                Lihat pertandingan hari itu
              </Link>
            </Button>
          </div>
        </div>
      ) : null}

      {plan ? (
        <>
          <section className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-slate-900">{plan.file.rows} pertandingan</span>
            {range ? <span className="text-slate-500">· {range}</span> : null}
            {SUMMARY.map(([key, action]) =>
              plan.summary[key] > 0 ? (
                <Badge key={key} variant="outline" className={cn("border-0", ACTION[action].tone)}>
                  {plan.summary[key]} {ACTION[action].label.toLowerCase()}
                </Badge>
              ) : null,
            )}
          </section>

          {plan.problems.length > 0 ? (
            <ul role="alert" className="space-y-1 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              {plan.problems.map((problem) => <li key={problem}>{problem}</li>)}
            </ul>
          ) : null}
          {plan.warnings.length > 0 ? (
            <details className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <summary className="cursor-pointer font-semibold">{plan.warnings.length} catatan dari file</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {plan.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            </details>
          ) : null}

          <Card className="rounded-3xl shadow-sm">
            <CardContent className="space-y-3 p-5 sm:p-6">
              <h3 className="font-semibold text-slate-900">1. Kategori</h3>
              <p className="text-xs leading-relaxed text-slate-500">
                Kolom Event di file (misalnya KELAS B, TAPA) adalah nama kategori di Tournament Planner. Event dipasangkan
                otomatis bila sama dengan nama atau kode kategori di aplikasi; bila berbeda, pilih kategorinya di sini.
                Pilihan Anda diingat untuk impor berikutnya.
              </p>
              <div className="hidden gap-2 text-xs font-semibold text-slate-500 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)_auto]">
                <span className="flex items-center gap-1.5"><SourceTag from="file" /> Event di file</span>
                <span className="flex items-center gap-1.5"><SourceTag from="app" /> Kategori di aplikasi</span>
                <span>Cara cocok</span>
              </div>
              <ul className="divide-y divide-slate-100">
                {plan.events.map((event) => (
                  <li key={event.source} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)_auto] sm:items-center">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-1.5 font-medium text-slate-900"><span className="sm:hidden"><SourceTag from="file" /></span>{event.source}</p>
                      <p className="text-xs text-slate-500">
                        {event.matches} pertandingan{event.groups.length > 0 ? ` · ${event.groups.length} grup` : ""}
                      </p>
                    </div>
                    <div className="space-y-1">
                    <span className="sm:hidden"><SourceTag from="app" /></span>
                    <select
                      aria-label={`Kategori untuk ${event.source}`}
                      className={selectClassName}
                      value={event.categoryId ?? ""}
                      disabled={mutation.pending}
                      onChange={(change) => mapEvent(event.source, change.target.value)}
                    >
                      <option value="" disabled>— Pilih kategori —</option>
                      {plan.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                    </select>
                    </div>
                    <Badge variant="outline" className={cn("w-fit border-0", MATCHED_BY[event.matchedBy].tone)}>{MATCHED_BY[event.matchedBy].label}</Badge>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card className="rounded-3xl shadow-sm">
            <CardContent className="space-y-3 p-5 sm:p-6">
              <h3 className="font-semibold text-slate-900">2. Tim yang perlu dipilih ({plan.teams.filter((team) => team.teamId === null).length})</h3>
              <p className="text-xs leading-relaxed text-slate-500">
                Nama di kolom Team 1/Team 2 dicocokkan dengan pemain tim yang terdaftar di kategori itu (hasil sinkron TMS atau
                pendaftaran). Yang tidak sama persis dipilih manual di sini. Tombol saran berisi tim terdaftar yang salah satu
                pemainnya sama (pasangan berbeda) atau namanya mirip (salah ketik); daftar pilihan berisi semua tim di kategori.
                Pilihan diingat, jadi file hari berikutnya langsung cocok.
              </p>
              {pending.length === 0 ? (
                <p className="text-sm text-brand-800">Semua tim di file sudah cocok dengan pendaftaran.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {pending.map((team) => (
                    <li key={team.key} className="space-y-2 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-slate-900"><SourceTag from="file" />{team.source}</p>
                        <Badge variant="outline" className={cn("border-0", MATCHED_BY[team.matchedBy].tone)}>{MATCHED_BY[team.matchedBy].label}</Badge>
                      </div>
                      {team.suggestions.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <SourceTag from="app" />
                          {team.suggestions.map((suggestion) => (
                            <button
                              key={suggestion.teamId}
                              type="button"
                              disabled={mutation.pending}
                              onClick={() => mapTeam(team.key, suggestion.teamId)}
                              className={cn(
                                "min-h-9 rounded-full border px-3 text-left text-xs",
                                team.teamId === suggestion.teamId ? "border-brand-500 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
                              )}
                            >
                              {REASON[suggestion.reason]}: {suggestion.displayName}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      <p className="flex items-center gap-1.5 text-xs text-slate-500"><SourceTag from="app" /> Tim terdaftar di kategori ini (hasil sinkron TMS atau pendaftaran)</p>
                      <SearchableSelect
                        label={`Tim untuk ${team.source}`}
                        placeholder="— Pilih tim dari pendaftaran —"
                        searchPlaceholder="Ketik nama tim atau pemain"
                        value={team.teamId}
                        disabled={mutation.pending}
                        options={(plan.categoryTeams[team.categoryId] ?? []).map((option) => ({ value: option.id, label: option.displayName }))}
                        onChange={(teamId) => mapTeam(team.key, teamId)}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {settled.length > 0 ? (
                <details className="text-sm">
                  <summary className="cursor-pointer text-slate-600">{settled.length} tim sudah cocok</summary>
                  <ul className="mt-2 space-y-1 text-xs text-slate-600">
                    {settled.map((team) => (
                      <li key={team.key} className="flex flex-wrap items-center gap-1.5">
                        <SourceTag from="file" /> {team.source} → <SourceTag from="app" /> {(plan.categoryTeams[team.categoryId] ?? []).find((option) => option.id === team.teamId)?.displayName}
                        <span className="text-slate-400"> · {MATCHED_BY[team.matchedBy].label.toLowerCase()}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </CardContent>
          </Card>

          <details className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <summary className="cursor-pointer font-semibold text-slate-900">3. Daftar pertandingan ({plan.matches.length})</summary>
            <ol className="mt-3 divide-y divide-slate-100 text-sm">
              {plan.matches.map((match) => (
                <li key={`${match.event}#${match.nr}`} className="grid gap-1 py-2 sm:grid-cols-[4rem_minmax(0,1fr)_auto] sm:items-start sm:gap-3">
                  <span className="font-semibold tabular-nums text-slate-700">{match.scheduledAt ? timeOf(match.scheduledAt, timeZone) : match.turn ? `#${match.turn}` : match.scheduledDay ? "Tanpa jam" : "–"}</span>
                  <div className="min-w-0">
                    <p className="text-xs text-slate-500">{match.event} #{match.nr} · {match.roundLabel}</p>
                    <p className="break-words text-slate-900">{match.home ?? "Belum ditentukan"} <span className="text-slate-400">vs</span> {match.away ?? "Belum ditentukan"}</p>
                    {match.changes.length > 0 ? <p className="text-xs text-slate-500">{match.changes.join(" · ")}</p> : null}
                  </div>
                  <Badge variant="outline" className={cn("w-fit border-0", ACTION[match.action].tone)}>{ACTION[match.action].label}</Badge>
                </li>
              ))}
            </ol>
          </details>

          {plan.stale.length > 0 ? (
            <Card className="rounded-3xl border-amber-200 shadow-sm">
              <CardContent className="space-y-3 p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-slate-900">4. Partai lama yang tidak ada di file ini ({plan.stale.length})</h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setRemoveIds(removeIds.length === plan.stale.length ? [] : plan.stale.map((match) => match.id))}
                  >
                    {removeIds.length === plan.stale.length ? "Batal pilih semua" : "Pilih semua"}
                  </Button>
                </div>
                <p className="text-xs leading-relaxed text-slate-500">
                  Partai hasil impor sebelumnya, di kategori dan hari yang sama dengan file ini, yang belum dimulai tetapi tidak
                  tercantum lagi di file (misalnya nomornya berubah atau impor sebelumnya salah). Tidak ada yang dihapus kecuali
                  Anda mencentangnya. Partai yang sudah dimulai tidak muncul di sini.
                </p>
                <ul className="divide-y divide-slate-100 text-sm">
                  {plan.stale.map((match) => (
                    <li key={match.id}>
                      <label className="grid cursor-pointer gap-1 py-2 sm:grid-cols-[auto_5rem_minmax(0,1fr)_auto] sm:items-start sm:gap-3">
                        <input
                          type="checkbox"
                          className="mt-1 size-4 accent-red-600"
                          checked={removeIds.includes(match.id)}
                          onChange={() => toggleRemove(match.id)}
                          aria-label={`Hapus ${match.event} #${match.nr}`}
                        />
                        <span className="font-semibold tabular-nums text-slate-700">
                          {match.scheduledAt ? timeOf(match.scheduledAt, timeZone) : match.turn ? `#${match.turn}` : match.scheduledDay ? "Tanpa jam" : "–"}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs text-slate-500">{match.event} #{match.nr} · {match.roundLabel}</span>
                          <span className="block break-words text-slate-900">
                            {match.home ?? "Belum ditentukan"} <span className="text-slate-400">vs</span> {match.away ?? "Belum ditentukan"}
                          </span>
                        </span>
                        {match.called ? (
                          <Badge variant="outline" className="w-fit border-0 bg-amber-100 text-amber-900">Sudah dipanggil</Badge>
                        ) : null}
                      </label>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}

          <div className="flex flex-col gap-3 rounded-2xl border border-brand-200 bg-brand-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-brand-900">
              {plan.ready
                ? `Siap disimpan: ${plan.summary.create} baru, ${plan.summary.update} diperbarui${removing > 0 ? `, ${removing} partai lama dihapus` : ""}.`
                : "Lengkapi pilihan kategori dan tim di atas sebelum menyimpan."}
            </p>
            {plan.ready ? (
              <ConfirmAction
                label="Simpan jadwal"
                title="Simpan jadwal dari file ini?"
                description={
                  removing > 0
                    ? `Pertandingan baru dibuat dan yang berubah diperbarui. ${removing} partai lama yang Anda centang dihapus permanen (panggilan lapangannya ikut dibatalkan). Pertandingan yang sudah dimainkan tidak diubah.`
                    : "Pertandingan baru dibuat dan yang berubah diperbarui. Pertandingan yang sudah dimainkan tidak diubah, dan tidak ada yang dihapus."
                }
                pending={mutation.pending}
                onConfirm={save}
              />
            ) : (
              <Button size="sm" disabled>Simpan jadwal</Button>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
