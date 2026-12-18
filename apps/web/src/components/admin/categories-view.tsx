"use client";

import {
  createCategoryRequestSchema,
  type AdminCategoryDetail,
  type TieRubberDefinition,
} from "@tournament/contracts";
import { ArrowRight, LayoutGrid, Plus, Settings2, Upload, Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import {
  RelaySegmentsEditor,
  allOpenDoubles,
  parseCheckpoints,
  segmentsFor,
} from "@/components/admin/relay-segments-editor";
import {
  DEFAULT_TIE_RUBBERS,
  TieRubbersEditor,
} from "@/components/admin/tie-rubbers-editor";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import {
  categoryFormatText,
  categoryStatusLabel,
  categoryKindLabel,
} from "@/lib/labels";

export function CategoriesView({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(
    () =>
      adminApi.categories.list(api, tournamentId).then((result) => result.data),
    [api, tournamentId],
  );
  const mutation = useAdminMutation();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    name: "",
    code: "",
    discipline: "SINGLES",
    competitionMode: "INDIVIDUAL",
    rosterSize: "4",
    rosterMaxSize: "",
    teamMatchFormat: "NORMAL",
    relayCheckpoints: "",
    relaySegments: [] as TieRubberDefinition[],
    tieRubbers: [...DEFAULT_TIE_RUBBERS],
    minTeams: "2",
    maxTeams: "",
    displayOrder: "0",
  });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const kinds = segmentsFor(parseCheckpoints(form.relayCheckpoints), form.relaySegments);
    // No format here: like a category imported from TMS, it is picked afterwards in "Format & aturan".
    const parsed = createCategoryRequestSchema.safeParse({
      ...form,
      teamMatchFormat:
        form.competitionMode === "TEAM" ? form.teamMatchFormat : undefined,
      relayCheckpoints:
        form.competitionMode === "TEAM" &&
        form.teamMatchFormat === "RELAY" &&
        form.relayCheckpoints.trim()
          ? form.relayCheckpoints.split(",").map(Number)
          : undefined,
      relaySegments:
        form.competitionMode === "TEAM" &&
        form.teamMatchFormat === "RELAY" &&
        !allOpenDoubles(kinds)
          ? kinds
          : undefined,
      tieRubbers:
        form.competitionMode === "TEAM" && form.teamMatchFormat === "NORMAL"
          ? form.tieRubbers
          : undefined,
      rosterSize:
        form.competitionMode === "TEAM" ? Number(form.rosterSize) : undefined,
      rosterMaxSize:
        form.competitionMode === "TEAM" && form.rosterMaxSize
          ? Number(form.rosterMaxSize)
          : undefined,
      minTeams: Number(form.minTeams),
      maxTeams: form.maxTeams ? Number(form.maxTeams) : undefined,
      displayOrder: Number(form.displayOrder),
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
    const created = await mutation.run(
      () => adminApi.categories.create(api, tournamentId, parsed.data),
      "Kategori dibuat. Pilih formatnya di tab Format & aturan.",
    );
    if (created) {
      resource.setData([...(resource.data ?? []), created]);
      setOpen(false);
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="Persiapan turnamen"
        title="Kategori"
        description="Buat kategori tunggal atau ganda, lalu buka untuk mengatur format, pendaftaran, dan pertandingannya."
        action={
          <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href={`/admin/participant-import?tournamentId=${tournamentId}`}>
              <Upload className="size-4" />
              Impor peserta
            </Link>
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button>
                <Plus className="size-4" />
                Kategori baru
              </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Buat kategori</DialogTitle>
                <DialogDescription>
                  Format pertandingan (fase grup, sistem gugur, atau keduanya)
                  dipilih setelah kategori dibuat, di tab Format & aturan.
                </DialogDescription>
              </DialogHeader>
              <form className="space-y-4" onSubmit={submit}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Nama">
                    <Input
                      value={form.name}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          name: event.target.value,
                          code:
                            form.code ||
                            event.target.value
                              .toUpperCase()
                              .replace(/[^A-Z0-9]+/g, "_")
                              .replace(/^_|_$/g, "")
                              .slice(0, 12),
                        })
                      }
                    />
                  </Field>
                  <Field
                    label="Kode"
                    hint="Huruf besar, angka, atau garis bawah. Maks. 12 karakter."
                  >
                    <Input
                      value={form.code}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          code: event.target.value.toUpperCase(),
                        })
                      }
                    />
                  </Field>
                  <Field
                    label="Mode kompetisi"
                    hint={
                      form.competitionMode === "TEAM"
                        ? "Beregu mendaftar lewat skuad tim. Pilih normal atau estafet."
                        : undefined
                    }
                  >
                    <select
                      className={selectClassName}
                      value={form.competitionMode}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          competitionMode: event.target.value,
                        })
                      }
                    >
                      <option value="INDIVIDUAL">Perorangan</option>
                      <option value="TEAM">Beregu</option>
                    </select>
                  </Field>
                  {form.competitionMode === "INDIVIDUAL" && (
                    <Field
                      label="Jenis"
                      hint={
                        form.discipline === "DOUBLES"
                          ? "Satu tim adalah satu pasangan (2 pemain)."
                          : "Satu tim adalah satu pemain."
                      }
                    >
                      <select
                        className={selectClassName}
                        value={form.discipline}
                        onChange={(event) =>
                          setForm({ ...form, discipline: event.target.value })
                        }
                      >
                        <option value="SINGLES">Tunggal</option>
                        <option value="DOUBLES">Ganda</option>
                      </select>
                    </Field>
                  )}
                  {form.competitionMode === "TEAM" && (
                    <>
                      <Field
                        label="Minimal pemain per tim"
                        hint="Tiap tim paling sedikit berisi sejumlah ini."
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
                  <>
                    {form.competitionMode === "TEAM" && (
                      <>
                        <Field label="Format beregu">
                          <select
                            className={selectClassName}
                            value={form.teamMatchFormat}
                            onChange={(event) =>
                              setForm({
                                ...form,
                                teamMatchFormat: event.target.value,
                              })
                            }
                          >
                            <option value="NORMAL">Normal (per partai)</option>
                            <option value="RELAY">
                              Estafet (skor kumulatif)
                            </option>
                          </select>
                        </Field>
                        {form.teamMatchFormat === "NORMAL" && (
                          <div className="sm:col-span-2">
                            <TieRubbersEditor
                              value={form.tieRubbers}
                              onChange={(tieRubbers) =>
                                setForm({ ...form, tieRubbers })
                              }
                            />
                          </div>
                        )}
                        {form.teamMatchFormat === "RELAY" && (
                          <Field
                            label="Checkpoint estafet"
                            hint="Pisahkan dengan koma, misalnya 20,40,60"
                          >
                            <Input
                              value={form.relayCheckpoints}
                              onChange={(event) =>
                                setForm({
                                  ...form,
                                  relayCheckpoints: event.target.value,
                                })
                              }
                            />
                          </Field>
                        )}
                        {form.teamMatchFormat === "RELAY" && (
                          <div className="sm:col-span-2">
                            <RelaySegmentsEditor
                              checkpoints={parseCheckpoints(form.relayCheckpoints)}
                              value={form.relaySegments}
                              onChange={(relaySegments) =>
                                setForm({ ...form, relaySegments })
                              }
                            />
                          </div>
                        )}
                      </>
                    )}
                  </>
                  <Field
                    label="Minimal tim"
                    hint="Batas minimal peserta kategori. Satu tim berarti pemain, pasangan, atau skuad sesuai jenisnya."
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
                    hint="Opsional. Batas maksimal peserta kategori; ukuran grup diatur terpisah."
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
                </div>
                <Feedback error={mutation.error} success={mutation.success} />
                <Button className="w-full" disabled={mutation.pending}>
                  {mutation.pending ? "Membuat…" : "Buat kategori"}
                </Button>
              </form>
            </DialogContent>
          </Dialog>
          </div>
        }
      />
      {resource.loading ? (
        <LoadingState label="Memuat kategori…" />
      ) : resource.error ? (
        <ErrorState description={errorMessage(resource.error)} />
      ) : resource.data?.length === 0 ? (
        <EmptyState
          title="Belum ada kategori"
          description="Buat kategori sebelum pendaftaran dibuka."
        />
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          {resource.data?.map((category) => (
            <CategoryCard key={category.id} category={category} />
          ))}
        </div>
      )}
    </>
  );
}

function CategoryCard({ category }: { category: AdminCategoryDetail }) {
  return (
    <Card className="group flex min-w-0 flex-col overflow-hidden rounded-3xl border-slate-200/80 shadow-lg shadow-slate-900/5 transition-shadow duration-300 hover:shadow-xl hover:shadow-brand-900/10 motion-safe:animate-fade-up motion-reduce:transition-none">
      <div aria-hidden="true" className="h-1 bg-gradient-to-r from-brand-700 via-brand-400 to-accent-300" />
      <CardHeader className="gap-4 bg-gradient-to-br from-brand-50/70 via-white to-white">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl border border-brand-100 bg-white text-brand-700 shadow-sm">
            <LayoutGrid aria-hidden="true" className="size-5" />
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="rounded-full border-brand-100 bg-brand-50 px-3 py-1 text-brand-800">
              {categoryStatusLabel[category.status]}
            </Badge>
            {category.competitionMode === "TEAM" && (
              <Badge variant="outline" className="gap-1 rounded-full border-slate-200 bg-white px-3 py-1 text-slate-600"><Users aria-hidden="true" className="size-3" />Beregu</Badge>
            )}
          </div>
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-xs font-bold uppercase tracking-widest text-brand-700">{category.code}</p>
          <CardTitle className="break-words text-xl leading-snug">{category.name}</CardTitle>
          <CardDescription className="mt-2 leading-relaxed">
            {categoryKindLabel(category)} · {categoryFormatText(category)}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-5">
        <div className="grid grid-cols-3 gap-2 text-center text-sm">
          <Metric label="Tim" value={category.confirmedTeams} highlighted />
          <Metric label="Minimal tim" value={category.minTeams} />
          <Metric label="Maksimal tim" value={category.maxTeams ?? "—"} />
        </div>
        <div className="rounded-2xl border border-brand-100 bg-brand-50/60 px-3.5 py-3 text-brand-900">
          <div className="flex items-start gap-2.5">
            <Users aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-brand-700" />
            <div>
              <p className="text-xs font-semibold">Cara membaca jumlah tim</p>
              <p className="mt-1 text-xs leading-relaxed text-brand-800">
                {teamUnitDescription(category)}. Jadi angka 4 berarti ada 4 {teamUnitNoun(category)} terdaftar di kategori. Jumlah tim per grup diatur terpisah di Format &amp; aturan.
              </p>
            </div>
          </div>
        </div>
        {!category.formatChosen && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <Settings2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <div><p className="font-semibold">Format belum dipilih</p><p className="mt-1 text-xs leading-relaxed text-amber-800">Pilih format pertandingan untuk melanjutkan pengaturan kategori.</p></div>
          </div>
        )}
        <Button asChild className="mt-auto min-h-11 w-full justify-between rounded-xl shadow-sm motion-reduce:transition-none">
          <Link
            href={
              category.formatChosen
                ? `/admin/categories/${category.id}`
                : `/admin/categories/${category.id}?tab=configuration`
            }
          >
            {category.formatChosen ? "Buka kategori" : "Pilih format"}
            <ArrowRight aria-hidden="true" className="size-4 motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:translate-x-1" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function teamUnitDescription(category: AdminCategoryDetail) {
  if (category.competitionMode === "TEAM") {
    return "Satu tim berarti satu skuad beregu";
  }
  if (category.discipline === "DOUBLES") {
    return "Satu tim berarti satu pasangan (2 pemain)";
  }
  return "Satu tim berarti satu pemain";
}

function teamUnitNoun(category: AdminCategoryDetail) {
  if (category.competitionMode === "TEAM") {
    return "skuad beregu";
  }
  if (category.discipline === "DOUBLES") {
    return "pasangan";
  }
  return "pemain";
}

function Metric({ label, value, highlighted = false }: { label: string; value: string | number; highlighted?: boolean }) {
  return (
    <div className={`min-w-0 rounded-2xl border px-2 py-4 ${highlighted ? "border-brand-100 bg-brand-50 text-brand-900" : "border-slate-100 bg-slate-50/80 text-slate-800"}`}>
      <p className={`text-[11px] font-medium ${highlighted ? "text-brand-700" : "text-slate-500"}`}>{label}</p>
      <p className="mt-1 break-words text-2xl font-bold tracking-tight tabular-nums">{value}</p>
    </div>
  );
}
