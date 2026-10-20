"use client";

import { updateCategoryRequestSchema } from "@tournament/contracts";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { BracketAdminView } from "@/components/admin/bracket-admin-view";
import { RelayConfigurationCard } from "@/components/admin/relay-configuration-card";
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
  disciplineLabel,
} from "@/lib/labels";

const TABS = [
  "overview",
  "configuration",
  "registrations",
  "stages",
  "standings",
  "bracket",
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
  });
  useEffect(() => {
    if (resource.data)
      setForm({
        name: resource.data.name,
        minTeams: String(resource.data.minTeams),
        maxTeams: resource.data.maxTeams?.toString() ?? "",
        displayOrder: String(resource.data.displayOrder),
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

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const parsed = updateCategoryRequestSchema.safeParse({
      name: form.name,
      minTeams: Number(form.minTeams),
      maxTeams: form.maxTeams ? Number(form.maxTeams) : null,
      displayOrder: Number(form.displayOrder),
    });
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(parsed.error.issues[0]?.message ?? "Data kategori tidak valid"),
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
        description={`${category.code} · ${disciplineLabel[category.discipline]} · ${competitionModeLabel[category.competitionMode]} · ${categoryFormatText(category)}`}
        action={
          <div className="flex flex-wrap gap-2">
            {!category.formatChosen && (
              <Badge variant="destructive">Format belum dipilih</Badge>
            )}
            <Badge>{categoryStatusLabel[category.status]}</Badge>
          </div>
        }
      />
      {category.competitionMode === "TEAM" && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p>
            Kategori beregu mendaftar lewat skuad tim di tab Pendaftaran & tim. Undian,
            bagan, dan pencatatan skor masih ditolak sampai fitur beregu lengkap tersedia.
          </p>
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
        <TabsList className="mb-5 h-auto max-w-full flex-wrap justify-start">
          <TabsTrigger value="overview">Ringkasan</TabsTrigger>
          <TabsTrigger value="configuration">
            Format & aturan
            {!category.formatChosen && (
              <span
                aria-label="perlu diisi"
                className="ml-1.5 inline-block size-2 rounded-full bg-amber-500"
              />
            )}
          </TabsTrigger>
          <TabsTrigger value="registrations">Pendaftaran & tim</TabsTrigger>
          <TabsTrigger value="stages">Babak & undian</TabsTrigger>
          <TabsTrigger value="standings">Klasemen</TabsTrigger>
          <TabsTrigger value="bracket">Bagan</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
            <Card>
              <CardHeader>
                <CardTitle>Detail kategori</CardTitle>
                <CardDescription>
                  Data ini terkunci setelah undian dilakukan.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form className="space-y-4" onSubmit={save}>
                  <Field label="Nama">
                    <Input
                      value={form.name}
                      onChange={(event) =>
                        setForm({ ...form, name: event.target.value })
                      }
                    />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-3">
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
                    disabled={
                      mutation.pending ||
                      !["DRAFT", "REGISTRATION"].includes(category.status)
                    }
                  >
                    {mutation.pending ? "Menyimpan…" : "Simpan kategori"}
                  </Button>
                </form>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Ringkasan kompetisi</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <Summary label="Format" value={categoryFormatText(category)} />
                <Summary
                  label="Tim terkonfirmasi"
                  value={category.confirmedTeams}
                />
                <Summary
                  label="Penilaian"
                  value={category.formatSummary.scoring}
                />
                {category.formatChosen && (
                  <>
                    <Summary
                      label="Fase grup"
                      value={category.formatSummary.groupStage ?? "Tidak dipakai"}
                    />
                    <Summary
                      label="Sistem gugur"
                      value={category.formatSummary.knockout ?? "Tidak dipakai"}
                    />
                  </>
                )}
                <Button asChild variant="outline" className="w-full">
                  <Link
                    href={`/admin/matches?categoryId=${category.id}&tournamentId=${category.tournamentId}`}
                  >
                    Lihat pertandingan
                  </Link>
                </Button>
                <Button asChild variant="outline" className="w-full">
                  <Link
                    href={`/admin/tournaments/${category.tournamentId}/courts`}
                  >
                    Kelola lapangan
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
        <TabsContent value="configuration">
          {category.teamMatchFormat === "RELAY" && <RelayConfigurationCard api={api} category={category} onSaved={() => resource.reload()} />}
          <ConfigurationEditor api={api} category={category} />
        </TabsContent>
        <TabsContent value="registrations">
          <RegistrationsTeams api={api} category={category} />
        </TabsContent>
        <TabsContent value="stages">
          <StagesWorkspace api={api} category={category} />
        </TabsContent>
        <TabsContent value="standings">
          <StandingsQualification
            api={api}
            categoryId={category.id}
            hasKnockout={category.configuration.knockout.enabled}
          />
        </TabsContent>
        <TabsContent value="bracket">
          <BracketAdminView
            api={api}
            categoryId={category.id}
            hasKnockout={category.configuration.knockout.enabled}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}

function Summary({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
        {label}
      </p>
      <p className="mt-1 text-slate-700">{value}</p>
    </div>
  );
}
