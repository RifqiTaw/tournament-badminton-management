"use client";

import { updateCategoryRequestSchema } from "@tournament/contracts";
import {
  Activity,
  ArrowRight,
  LayoutGrid,
  ListChecks,
  MapPin,
  Medal,
  RotateCcw,
  Save,
  Settings2,
  Trophy,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { BracketAdminView } from "@/components/admin/bracket-admin-view";
import { RelayConfigurationCard } from "@/components/admin/relay-configuration-card";
import { TieRubbersConfigurationCard } from "@/components/admin/tie-rubbers-configuration-card";
import { ReasonAction } from "@/components/admin/confirm-action";
import { ConfigurationEditor } from "@/components/admin/configuration-editor";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field } from "@/components/admin/form-field";
import { RegistrationsTeams } from "@/components/admin/registrations-teams";
import { StagesWorkspace } from "@/components/admin/stages-workspace";
import { StandingsQualification } from "@/components/admin/standings-qualification";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import {
  categoryFormatText,
  categoryStatusLabel,
  competitionModeLabel,
  categoryKindLabel,
} from "@/lib/labels";

const TABS = [
  "overview",
  "configuration",
  "registrations",
  "stages",
  "standings",
  "bracket",
] as const;

const TAB_ITEMS = [
  { value: "overview", label: "Ringkasan", icon: LayoutGrid },
  { value: "configuration", label: "Format & aturan", icon: Settings2 },
  { value: "registrations", label: "Pendaftaran & tim", icon: Users },
  { value: "stages", label: "Babak & undian", icon: ListChecks },
  { value: "standings", label: "Klasemen", icon: Medal },
  { value: "bracket", label: "Bagan", icon: Trophy },
] as const;

export function CategoryDetailView({ categoryId }: { categoryId: string }) {
  const { api } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get("tab");
  // Controlled and mirrored to ?tab= so a save, a realtime reload or a page refresh
  // keeps the organiser on the tab they were working in.
  const [tab, setTab] = useState<string>(
    TABS.includes(requestedTab as (typeof TABS)[number])
      ? requestedTab!
      : "overview",
  );
  useEffect(() => {
    if (TABS.includes(requestedTab as (typeof TABS)[number]))
      setTab(requestedTab!);
  }, [requestedTab]);
  function changeTab(value: string) {
    setTab(value);
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", value);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }
  const resource = useAdminResource(
    () => adminApi.categories.get(api, categoryId),
    [api, categoryId],
  );
  useRealtimeInvalidation({ scope: "CATEGORY", id: categoryId }, () => {
    void resource.reload();
  });
  const mutation = useAdminMutation();
  const [form, setForm] = useState({
    name: "",
    minTeams: "2",
    maxTeams: "",
    displayOrder: "0",
    rosterSize: "",
    rosterMaxSize: "",
  });
  useEffect(() => {
    if (resource.data)
      setForm({
        name: resource.data.name,
        minTeams: String(resource.data.minTeams),
        maxTeams: resource.data.maxTeams?.toString() ?? "",
        displayOrder: String(resource.data.displayOrder),
        rosterSize: resource.data.rosterSize?.toString() ?? "",
        rosterMaxSize: resource.data.rosterMaxSize?.toString() ?? "",
      });
  }, [resource.data]);
  // Only the first load replaces the page; later reloads keep the tabs mounted.
  if (!resource.data)
    return resource.error ? (
      <ErrorState description={errorMessage(resource.error)} />
    ) : (
      <LoadingState label="Memuat kategori…" />
    );
  const category = resource.data;
  // Draw, standings and bracket of an imported (PBSI) schedule live in Tournament Planner.
  const imported = category.scheduleSource === "IMPORT";
  // A team category cannot be drawn until it knows how two squads play each other.
  const missingTeamSetup =
    category.teamMatchFormat === "NORMAL" && category.tieRubbers === null
      ? "Susunan partai"
      : category.teamMatchFormat === "RELAY" && !category.relayCheckpoints
        ? "Checkpoint estafet"
        : null;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const parsed = updateCategoryRequestSchema.safeParse({
      name: form.name,
      minTeams: Number(form.minTeams),
      maxTeams: form.maxTeams ? Number(form.maxTeams) : null,
      displayOrder: Number(form.displayOrder),
      ...(category.competitionMode === "TEAM"
        ? {
            rosterSize: Number(form.rosterSize),
            rosterMaxSize: form.rosterMaxSize ? Number(form.rosterMaxSize) : null,
          }
        : {}),
    });
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.message ?? "Data kategori tidak valid",
            ),
          ),
        "",
      );
      return;
    }
    const updated = await mutation.run(
      () => adminApi.categories.update(api, category.id, parsed.data),
      "Kategori disimpan.",
    );
    if (updated) resource.setData(updated);
  }

  return (
    <>
      <PageHeading
        eyebrow="Ruang kerja kategori"
        title={category.name}
        description={`${category.code} · ${categoryKindLabel(category)}${category.competitionMode === "TEAM" ? "" : ` · ${competitionModeLabel[category.competitionMode]}`} · ${categoryFormatText(category)}`}
        action={
          <div className="flex flex-wrap gap-2">
            {!category.formatChosen && (
              <Badge variant="destructive">Format belum dipilih</Badge>
            )}
            <Badge>{categoryStatusLabel[category.status]}</Badge>
          </div>
        }
      />
      {missingTeamSetup && tab !== "configuration" && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p>
            {missingTeamSetup} belum diisi. Isi dulu di tab{" "}
            <strong>Format & aturan</strong> sebelum undian atau pembuatan bagan.
          </p>
          <Button size="sm" onClick={() => changeTab("configuration")}>
            Atur sekarang
          </Button>
        </div>
      )}
      {!category.formatChosen && tab !== "configuration" && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p>
            Kategori ini belum punya format pertandingan. Pilih dulu di tab{" "}
            <strong>Format & aturan</strong> sebelum undian.
          </p>
          <Button size="sm" onClick={() => changeTab("configuration")}>
            Pilih format
          </Button>
        </div>
      )}
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList
          aria-label="Bagian kategori"
          className="scrollbar-none mb-6 flex h-auto w-full max-w-full flex-nowrap justify-start gap-1 overflow-x-auto rounded-2xl border border-white bg-white/80 p-2 shadow-lg shadow-slate-900/5 sm:gap-2"
        >
          {TAB_ITEMS.map((item) => (
            <TabsTrigger
              key={item.value}
              value={item.value}
              className="group min-h-11 shrink-0 gap-2 whitespace-nowrap rounded-xl px-4 py-3 text-sm font-semibold text-slate-500 transition-colors duration-200 hover:bg-brand-50 hover:text-brand-800 data-[state=active]:bg-brand-800 data-[state=active]:text-white data-[state=active]:shadow-md data-[state=active]:shadow-brand-950/20 lg:flex-1 motion-reduce:transition-none"
            >
              <item.icon
                aria-hidden="true"
                className="size-4 shrink-0 motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:-translate-y-0.5"
              />
              {item.label}
              {item.value === "configuration" && !category.formatChosen ? (
                <span
                  aria-label="perlu diisi"
                  className="size-2 shrink-0 rounded-full bg-amber-400"
                />
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
            <Card className="min-w-0 overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up">
              <CardHeader className="gap-3 border-b border-brand-100/60 bg-gradient-to-r from-brand-50/80 to-white p-5 sm:p-7">
                <div className="flex items-center gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-brand-800 text-white shadow-md shadow-brand-900/15">
                    <Settings2 aria-hidden="true" className="size-5" />
                  </span>
                  <div>
                    <p className="mb-1 text-[10px] font-bold uppercase tracking-widest text-brand-700">
                      Pengaturan dasar
                    </p>
                    <CardTitle className="text-xl">Detail kategori</CardTitle>
                  </div>
                </div>
                <CardDescription>
                  Data ini terkunci setelah undian dilakukan.
                </CardDescription>
              </CardHeader>
              <CardContent className="p-5 sm:p-7">
                <form className="space-y-5" onSubmit={save}>
                  <Field label="Nama">
                    <Input
                      value={form.name}
                      onChange={(event) =>
                        setForm({ ...form, name: event.target.value })
                      }
                    />
                  </Field>
                  <div className="grid gap-5 sm:grid-cols-2">
                    {category.competitionMode === "TEAM" && (
                      <>
                        <Field
                          label="Minimal pemain per tim"
                          hint="Tiap skuad paling sedikit berisi sejumlah ini."
                        >
                          <Input
                            min="1"
                            type="number"
                            value={form.rosterSize}
                            onChange={(event) =>
                              setForm({ ...form, rosterSize: event.target.value })
                            }
                          />
                        </Field>
                        <Field
                          label="Maksimal pemain per tim"
                          hint="Kosongkan jika jumlahnya bebas."
                        >
                          <Input
                            min="1"
                            type="number"
                            value={form.rosterMaxSize}
                            onChange={(event) =>
                              setForm({ ...form, rosterMaxSize: event.target.value })
                            }
                          />
                        </Field>
                      </>
                    )}
                    <Field
                      label="Minimal tim"
                      hint="Jumlah tim terkonfirmasi yang dibutuhkan sebelum turnamen dimulai. Di ganda, satu pasangan = satu tim."
                    >
                      <Input
                        min="2"
                        type="number"
                        value={form.minTeams}
                        onChange={(event) =>
                          setForm({ ...form, minTeams: event.target.value })
                        }
                      />
                    </Field>
                    <Field
                      label="Maksimal tim"
                      hint="Konfirmasi berhenti jika jumlah tim sudah mencapai angka ini. Kosong = tanpa batas."
                    >
                      <Input
                        min="2"
                        type="number"
                        value={form.maxTeams}
                        onChange={(event) =>
                          setForm({ ...form, maxTeams: event.target.value })
                        }
                      />
                    </Field>
                    <Field
                      label="Urutan tampil"
                      hint="Posisi kategori ini di daftar (0 = paling atas). Tidak memengaruhi pertandingan."
                    >
                      <Input
                        min="0"
                        type="number"
                        value={form.displayOrder}
                        onChange={(event) =>
                          setForm({ ...form, displayOrder: event.target.value })
                        }
                      />
                    </Field>
                  </div>
                  <Feedback error={mutation.error} success={mutation.success} />
                  <Button
                    className="min-h-11 w-full rounded-xl shadow-sm sm:w-auto"
                    disabled={
                      mutation.pending ||
                      !["DRAFT", "REGISTRATION"].includes(category.status)
                    }
                  >
                    <Save aria-hidden="true" className="size-4" />
                    {mutation.pending ? "Menyimpan…" : "Simpan kategori"}
                  </Button>
                </form>
              </CardContent>
            </Card>
            <Card className="min-w-0 overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up">
              <CardHeader className="gap-3 bg-gradient-to-br from-brand-900 to-slate-950 p-5 text-white sm:p-6">
                <div className="flex items-center gap-2">
                  <Trophy
                    aria-hidden="true"
                    className="size-5 text-accent-300"
                  />
                  <CardTitle>Ringkasan kompetisi</CardTitle>
                </div>
                <div className="flex items-end justify-between gap-3 border-t border-white/10 pt-3">
                  <div>
                    <p className="text-xs text-brand-100">Tim terkonfirmasi</p>
                    <p className="mt-1 text-4xl font-bold tracking-tight tabular-nums">
                      {category.confirmedTeams}
                    </p>
                  </div>
                  <Users
                    aria-hidden="true"
                    className="mb-1 size-7 text-brand-300"
                  />
                </div>
              </CardHeader>
              <CardContent className="space-y-4 p-5 text-sm sm:p-6">
                <Summary label="Format" value={categoryFormatText(category)} />
                <Summary
                  label="Penilaian"
                  value={category.formatSummary.scoring}
                />
                {category.formatChosen && (
                  <>
                    <Summary
                      label="Fase grup"
                      value={
                        category.formatSummary.groupStage ?? "Tidak dipakai"
                      }
                    />
                    <Summary
                      label="Sistem gugur"
                      value={category.formatSummary.knockout ?? "Tidak dipakai"}
                    />
                  </>
                )}
                <Button
                  asChild
                  variant="outline"
                  className="min-h-11 w-full justify-between rounded-xl border-brand-200 bg-brand-50 text-brand-800 hover:bg-brand-800 hover:text-white"
                >
                  <Link
                    href={`/admin/matches?categoryId=${category.id}&tournamentId=${category.tournamentId}`}
                  >
                    <span className="flex items-center gap-2">
                      <Activity aria-hidden="true" className="size-4" />
                      Lihat pertandingan
                    </span>
                    <ArrowRight aria-hidden="true" className="size-4" />
                  </Link>
                </Button>
                <Button
                  asChild
                  variant="outline"
                  className="min-h-11 w-full justify-between rounded-xl"
                >
                  <Link
                    href={`/admin/tournaments/${category.tournamentId}/courts`}
                  >
                    <span className="flex items-center gap-2">
                      <MapPin aria-hidden="true" className="size-4" />
                      Kelola lapangan
                    </span>
                    <ArrowRight aria-hidden="true" className="size-4" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            <ResetResultsCard categoryId={category.id} categoryName={category.name} imported={imported} />
          </div>
        </TabsContent>
        <TabsContent value="configuration">
          {category.teamMatchFormat === "NORMAL" && (
            <TieRubbersConfigurationCard
              api={api}
              category={category}
              onSaved={() => resource.reload()}
            />
          )}
          {category.teamMatchFormat === "RELAY" && (
            <RelayConfigurationCard
              api={api}
              category={category}
              onSaved={() => resource.reload()}
            />
          )}
          <ConfigurationEditor api={api} category={category} />
        </TabsContent>
        <TabsContent value="registrations">
          <RegistrationsTeams api={api} category={category} />
        </TabsContent>
        <TabsContent value="stages">
          {imported ? (
            <ImportedScheduleNotice tournamentId={category.tournamentId} part="Undian, grup, dan bagan" />
          ) : (
            <StagesWorkspace api={api} category={category} />
          )}
        </TabsContent>
        <TabsContent value="standings">
          {imported ? (
            <ImportedScheduleNotice tournamentId={category.tournamentId} part="Klasemen grup dan tim yang lolos" />
          ) : (
            <StandingsQualification
              api={api}
              categoryId={category.id}
              hasKnockout={category.configuration.knockout.enabled}
            />
          )}
        </TabsContent>
        <TabsContent value="bracket">
          {imported ? (
            <ImportedScheduleNotice tournamentId={category.tournamentId} part="Bagan gugur" />
          ) : (
            <BracketAdminView
              api={api}
              categoryId={category.id}
              hasKnockout={category.configuration.knockout.enabled}
            />
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}
/**
 * A category whose order of play is imported from Tournament Planner (PBSI) keeps its
 * draw, standings and bracket there; this app scores its matches live.
 */
function ImportedScheduleNotice({ tournamentId, part }: { tournamentId: string; part: string }) {
  return (
    <div className="space-y-3 rounded-2xl border border-sky-200 bg-sky-50 p-5 text-sm text-sky-950">
      <p className="font-semibold">{part} mengikuti Tournament Planner (PBSI)</p>
      <p className="leading-relaxed">
        Jadwal kategori ini diimpor dari Tournament Planner. Undian, klasemen, dan bagan resmi dikelola di sana; aplikasi
        ini mencatat skor setiap pertandingan secara langsung. Setiap hari, ekspor order of play terbaru lalu impor ulang,
        dan kirim hasil (Unduh hasil di halaman Pertandingan) untuk diinput ke Tournament Planner.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm">
          <Link href={`/admin/schedule-import?tournamentId=${tournamentId}`}>Impor jadwal PBSI</Link>
        </Button>
        <Button asChild size="sm" variant="outline" className="bg-white">
          <Link href={`/admin/call-desk?tournamentId=${tournamentId}`}>Meja panggil</Link>
        </Button>
      </div>
    </div>
  );
}

/**
 * Undoes a test run on a category: every played match goes back to not played.
 * Registrations, teams, rules, the draw and the schedule stay.
 */
function ResetResultsCard({ categoryId, categoryName, imported }: { categoryId: string; categoryName: string; imported: boolean }) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const [done, setDone] = useState<string | null>(null);
  return (
    <Card className="min-w-0 overflow-hidden rounded-3xl border-red-200 shadow-sm lg:col-start-2">
      <CardHeader className="border-b border-red-100 bg-red-50/60 p-5">
        <CardTitle className="flex items-center gap-2 text-base"><RotateCcw aria-hidden="true" className="size-5 text-red-700" />{imported ? "Bersihkan partai impor" : "Kosongkan hasil"}</CardTitle>
        <CardDescription>
          Untuk membersihkan tes. Semua partai kategori ini yang sudah dimulai, selesai, atau dibatalkan kembali ke
          &quot;Terjadwal&quot;: skor, live score, pemenang, dan panggilan lapangan dihapus. Pendaftar, tim, aturan,
          undian, dan jadwal tetap. Bagan gugur yang sudah dibuat dari klasemen grup tidak diubah. Tutup dulu halaman skor di HP wasit.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 p-5">
        <ReasonAction
          label="Kosongkan semua hasil"
          title={`Kosongkan semua hasil ${categoryName}?`}
          description="Hasil yang dihapus tidak bisa dikembalikan. Setiap partai yang dikosongkan dicatat di log bersama alasannya."
          variant="destructive"
          confirmText={categoryName}
          pending={mutation.pending}
          onConfirm={async (reason) => {
            const result = await mutation.run(
              () => adminApi.matches.resetCategoryResults(api, categoryId, reason),
              "",
            );
            if (result) setDone(result.reset === 0 ? "Tidak ada partai yang sudah dimainkan; tidak ada yang diubah." : `${result.reset} partai dikosongkan hasilnya dan kembali ke antrean meja panggil.`);
          }}
        />
        {imported ? <div className="space-y-2 border-t border-red-100 pt-3">
          <p className="text-xs leading-relaxed text-slate-600">
            Impor pertama salah dan ingin mengulang dari nol? Hapus semua partai yang belum dimulai, lalu impor file yang benar.
            Partai yang sedang atau sudah dimainkan tetap ada; kosongkan hasilnya dulu bila ikut mau dihapus.
          </p>
          <ReasonAction
            label="Hapus semua partai yang belum dimulai"
            title={`Hapus semua partai ${categoryName} yang belum dimulai?`}
            description="Semua partai hasil impor yang belum dimulai dihapus permanen, termasuk yang sudah dipanggil ke lapangan. Impor ulang file yang benar untuk membuatnya lagi. Alasannya dicatat di log."
            variant="destructive"
            confirmText={categoryName}
            pending={mutation.pending}
            onConfirm={async (reason) => {
              const result = await mutation.run(
                () => adminApi.matches.removeUnplayed(api, categoryId, reason),
                "",
              );
              if (result) setDone(result.removed === 0 ? "Tidak ada partai yang belum dimulai; tidak ada yang dihapus." : `${result.removed} partai yang belum dimulai dihapus.`);
            }}
          />
        </div> : null}
        <Feedback error={mutation.error} success={done} />
      </CardContent>
    </Card>
  );
}

function Summary({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-3">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">
        {label}
      </p>
      <p className="mt-1 break-words font-medium leading-relaxed text-slate-700">
        {value}
      </p>
    </div>
  );
}
