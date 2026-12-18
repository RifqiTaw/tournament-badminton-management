"use client";

import { AdminViewerCount } from "@/components/viewer-count";
import { updateTournamentRequestSchema, type AdminTournamentDetail } from "@tournament/contracts";
import {
  CalendarRange,
  Check,
  ListChecks,
  MapPin,
  RefreshCw,
  Settings2,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { ConfirmAction, ReasonAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field } from "@/components/admin/form-field";
import { TournamentLogosSection } from "@/components/admin/tournament-logos-section";
import { PublicLiveSwitch } from "@/components/admin/public-live-switch";
import { TimeZoneSelect } from "@/components/admin/time-zone-select";
import { TmsSyncDialog } from "@/components/admin/tms-sync-dialog";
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
import { Textarea } from "@/components/ui/textarea";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import { tournamentStatusLabel } from "@/lib/labels";

const TRANSITION_DONE: Record<
  "publish" | "close-registration" | "start" | "complete",
  string
> = {
  publish: "Pendaftaran turnamen dibuka.",
  "close-registration": "Pendaftaran turnamen ditutup.",
  start: "Turnamen dimulai.",
  complete: "Turnamen selesai.",
};

const TOURNAMENT_PHASES = [
  { status: "DRAFT", description: "Siapkan detail dan kategori pertandingan." },
  {
    status: "REGISTRATION_OPEN",
    description: "Terima dan verifikasi pendaftaran peserta.",
  },
  {
    status: "REGISTRATION_CLOSED",
    description: "Pastikan tim dan kategori siap bertanding.",
  },
  {
    status: "IN_PROGRESS",
    description: "Pantau pertandingan dan hasil setiap kategori.",
  },
  {
    status: "COMPLETED",
    description: "Seluruh rangkaian turnamen telah selesai.",
  },
] as const;

type DetailsForm = {
  name: string;
  description: string;
  startDate: string;
  endDate: string;
  venue: string;
  organizerName: string;
  timezone: string;
  matchDurationMinutes: string;
};

const EMPTY_FORM: DetailsForm = {
  name: "",
  description: "",
  startDate: "",
  endDate: "",
  venue: "",
  organizerName: "",
  timezone: "",
  matchDurationMinutes: "30",
};

/** The form as the server holds the tournament. */
const formOf = (tournament: AdminTournamentDetail): DetailsForm => ({
  name: tournament.name,
  description: tournament.description ?? "",
  startDate: tournament.startDate ?? "",
  endDate: tournament.endDate ?? "",
  venue: tournament.venue ?? "",
  organizerName: tournament.organizerName ?? "",
  timezone: tournament.timezone,
  matchDurationMinutes: String(tournament.matchDurationMinutes),
});


export function TournamentDetailView({
  tournamentId,
}: {
  tournamentId: string;
}) {
  const { api } = useAuth();
  const router = useRouter();
  const resource = useAdminResource(
    () => adminApi.tournaments.get(api, tournamentId),
    [api, tournamentId],
  );
  useRealtimeInvalidation({ scope: "TOURNAMENT", id: tournamentId }, () => {
    void resource.reload();
  });
  const mutation = useAdminMutation();
  // The form is the tournament as the server holds it, with only what was typed laid over it. A
  // reload (a score or a logo changed somewhere) brings new values into fields nobody touched
  // and leaves what is being typed alone; typing a value back to the saved one is no change.
  const baseline = useMemo(() => (resource.data ? formOf(resource.data) : EMPTY_FORM), [resource.data]);
  const [edits, setEdits] = useState<Partial<DetailsForm>>({});
  const form: DetailsForm = { ...baseline, ...edits };
  const changed = Object.keys(edits).length > 0;
  const edit = (key: keyof DetailsForm, value: string) =>
    setEdits((current) => {
      const next = { ...current, [key]: value };
      if (baseline[key] === value) delete next[key];
      return next;
    });

  // Only the first load replaces the page: later reloads run behind what is on screen, so the
  // page keeps its place instead of jumping to the top.
  if (resource.loading && resource.data?.id !== tournamentId)
    return <LoadingState label="Memuat turnamen…" />;
  if (resource.error || !resource.data)
    return (
      <div className="space-y-3">
        <ErrorState description={errorMessage(resource.error)} />
        <Button onClick={() => void resource.reload()}>Coba lagi</Button>
      </div>
    );
  const tournament = resource.data;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const { matchDurationMinutes, ...text } = form;
    const body = {
      ...Object.fromEntries(
        Object.entries(text).filter(([, value]) => value !== ""),
      ),
      matchDurationMinutes: Number(matchDurationMinutes),
    };
    const parsed = updateTournamentRequestSchema.safeParse(body);
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.path[0] === "matchDurationMinutes"
                ? "Durasi pertandingan harus 5–240 menit."
                : (parsed.error.issues[0]?.message ??
                    "Data turnamen tidak valid"),
            ),
          ),
        "",
      );
      return;
    }
    const updated = await mutation.run(
      () => adminApi.tournaments.update(api, tournamentId, parsed.data),
      "Detail turnamen disimpan.",
    );
    if (updated) {
      resource.setData(updated);
      // What was saved is what the form shows, even where the server kept its own value.
      setEdits({});
    }
  }

  async function transition(
    action: "publish" | "close-registration" | "start" | "complete",
  ) {
    const updated = await mutation.run(
      () => adminApi.tournaments.transition(api, tournamentId, action),
      TRANSITION_DONE[action],
    );
    if (updated) resource.setData(updated);
  }

  async function reasonTransition(action: "cancel" | "reopen", reason: string) {
    const updated = await mutation.run(
      () =>
        action === "cancel"
          ? adminApi.tournaments.cancel(api, tournamentId, { reason })
          : adminApi.tournaments.reopen(api, tournamentId, { reason }),
      action === "cancel" ? "Turnamen dibatalkan." : "Turnamen dibuka kembali.",
    );
    if (updated) resource.setData(updated);
  }

  return (
    <>
      <PageHeading
        eyebrow="Turnamen"
        title={tournament.name}
        description={`${tournament.slug} · ${tournament.timezone}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <AdminViewerCount tournamentId={tournamentId} />
            <Badge>{tournamentStatusLabel[tournament.status]}</Badge>
          </div>
        }
      />
      {tournament.tms && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
          <p>
            Terakhir diperbarui{" "}
            {new Date(tournament.tms.lastSyncedAt).toLocaleString("id-ID")}.
            Perbarui untuk menarik pendaftar baru, pergantian pasangan, dan
            pengunduran diri.
          </p>
          <TmsSyncDialog
            communityId={tournament.communityId}
            eventId={tournament.tms.eventId}
            eventName={tournament.name}
            onSynced={() => void resource.reload()}
            trigger={
              <Button size="sm" variant="outline">
                <RefreshCw className="size-4" />
                Perbarui
              </Button>
            }
          />
        </div>
      )}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <WorkspaceLink
          href={`/admin/tournaments/${tournamentId}/categories`}
          icon={<Settings2 className="size-5" />}
          label="Kategori & kompetisi"
        />
        <WorkspaceLink
          href={`/admin/participant-import?tournamentId=${tournamentId}`}
          icon={<UsersRound className="size-5" />}
          label="Impor peserta (drawing)"
        />
        <WorkspaceLink
          href={`/admin/tournaments/${tournamentId}/courts`}
          icon={<MapPin className="size-5" />}
          label="Lapangan"
        />
        <WorkspaceLink
          href={`/admin/matches?tournamentId=${tournamentId}`}
          icon={<ListChecks className="size-5" />}
          label="Pertandingan"
        />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader>
            <CardTitle>Detail turnamen</CardTitle>
            <CardDescription>
              Data dasar turnamen dan pengaturan jadwal.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={save}>
              <Field label="Nama">
                <Input
                  disabled={tournament.status === "COMPLETED"}
                  value={form.name}
                  onChange={(event) =>
                    edit("name", event.target.value)
                  }
                />
              </Field>
              <Field label="Deskripsi">
                <Textarea
                  disabled={tournament.status === "COMPLETED"}
                  value={form.description}
                  onChange={(event) =>
                    edit("description", event.target.value)
                  }
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Tanggal mulai">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    type="date"
                    value={form.startDate}
                    onChange={(event) =>
                      edit("startDate", event.target.value)
                    }
                  />
                </Field>
                <Field label="Tanggal selesai">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    type="date"
                    value={form.endDate}
                    onChange={(event) =>
                      edit("endDate", event.target.value)
                    }
                  />
                </Field>
                <Field label="Tempat">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    value={form.venue}
                    onChange={(event) =>
                      edit("venue", event.target.value)
                    }
                  />
                </Field>
                <Field label="Penyelenggara">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    value={form.organizerName}
                    onChange={(event) =>
                      edit("organizerName", event.target.value)
                    }
                  />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Zona waktu">
                  <TimeZoneSelect
                    disabled={tournament.status === "COMPLETED"}
                    value={form.timezone}
                    onChange={(timezone) => edit("timezone", timezone)}
                  />
                </Field>
                <Field
                  label="Perkiraan durasi pertandingan (menit)"
                  hint="Dipakai untuk cek bentrok: satu pertandingan dianggap memakai lapangan selama ini sejak jam mulainya."
                >
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    min="5"
                    max="240"
                    type="number"
                    value={form.matchDurationMinutes}
                    onChange={(event) =>
                      edit("matchDurationMinutes", event.target.value)
                    }
                  />
                </Field>
              </div>
              <TournamentLogosSection tournamentId={tournamentId} />
              <Feedback error={mutation.error} success={mutation.success} />
              <Button
                disabled={mutation.pending || tournament.status === "COMPLETED" || !changed}
                type="submit"
              >
                {mutation.pending ? "Menyimpan…" : "Simpan detail"}
              </Button>
            </form>
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
            <CardHeader className="gap-3 border-b border-brand-100/60 bg-gradient-to-br from-brand-50 to-white">
              <div className="flex items-center gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-brand-800 text-white shadow-md shadow-brand-900/15">
                  <ListChecks aria-hidden="true" className="size-5" />
                </span>
                <div>
                  <p className="mb-1 text-[10px] font-bold uppercase tracking-widest text-brand-700">
                    Progres kompetisi
                  </p>
                  <CardTitle>Tahapan turnamen</CardTitle>
                </div>
              </div>
              <CardDescription className="leading-relaxed">
                Ikuti urutan tahapan dan lanjutkan saat turnamen siap.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5 p-5 sm:p-6">
              {tournament.status === "CANCELLED" ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4">
                  <p className="font-semibold text-rose-800">
                    Turnamen dibatalkan
                  </p>
                  <p className="mt-1 text-sm leading-relaxed text-rose-700">
                    Buka kembali turnamen jika kompetisi akan dilanjutkan.
                  </p>
                </div>
              ) : (
                <ol aria-label="Tahapan turnamen">
                  {TOURNAMENT_PHASES.map((phase, index) => {
                    const currentIndex = TOURNAMENT_PHASES.findIndex(
                      (item) => item.status === tournament.status,
                    );
                    const active = phase.status === tournament.status;
                    const complete =
                      index < currentIndex || tournament.status === "COMPLETED";
                    return (
                      <li
                        key={phase.status}
                        aria-current={active ? "step" : undefined}
                        className="relative grid grid-cols-[2rem_minmax(0,1fr)] gap-3 pb-5 last:pb-0"
                      >
                        {index < TOURNAMENT_PHASES.length - 1 ? (
                          <span
                            aria-hidden="true"
                            className={`absolute bottom-0 left-4 top-8 w-px ${index < currentIndex ? "bg-brand-300" : "bg-slate-200"}`}
                          />
                        ) : null}
                        <span
                          aria-hidden="true"
                          className={`relative z-10 grid size-8 place-items-center rounded-full text-xs font-bold ring-4 ring-white ${active ? "bg-brand-800 text-white shadow-md shadow-brand-900/15" : complete ? "bg-brand-100 text-brand-800" : "bg-slate-100 text-slate-400"}`}
                        >
                          {complete ? <Check className="size-4" /> : index + 1}
                        </span>
                        <div
                          className={`min-w-0 rounded-xl px-3 py-2 ${active ? "border border-brand-100 bg-brand-50/70" : "border border-transparent"}`}
                        >
                          <p
                            className={`text-sm font-semibold ${active || complete ? "text-brand-900" : "text-slate-500"}`}
                          >
                            {tournamentStatusLabel[phase.status]}
                          </p>
                          {active ? (
                            <>
                              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                                {phase.description}
                              </p>
                              <span className="mt-2 inline-block text-[10px] font-bold uppercase tracking-wider text-brand-700">
                                Tahap saat ini
                              </span>
                            </>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
              <div className="grid gap-2 border-t border-slate-100 pt-4 [&_button]:h-auto [&_button]:min-h-11 [&_button]:w-full [&_button]:whitespace-normal [&_button]:rounded-xl [&_button]:py-2.5">
                {tournament.status === "DRAFT" && (
                  <ConfirmAction
                    label="Buka pendaftaran"
                    title="Buka pendaftaran?"
                    description="Turnamen tampil untuk publik dan semua kategori masuk tahap pendaftaran."
                    pending={mutation.pending}
                    onConfirm={() => transition("publish")}
                  />
                )}
                {tournament.status === "REGISTRATION_OPEN" && (
                  <ConfirmAction
                    label="Tutup pendaftaran"
                    title="Tutup pendaftaran?"
                    description="Pastikan semua pendaftaran sudah diproses dulu."
                    pending={mutation.pending}
                    onConfirm={() => transition("close-registration")}
                  />
                )}
                {tournament.status === "REGISTRATION_CLOSED" && (
                  <ConfirmAction
                    label="Mulai turnamen"
                    title="Mulai turnamen?"
                    description="Server mengecek kesiapan setiap kategori dan jumlah tim minimal."
                    pending={mutation.pending}
                    onConfirm={() => transition("start")}
                  />
                )}
                {tournament.status === "IN_PROGRESS" && (
                  <ConfirmAction
                    label="Selesaikan"
                    title="Selesaikan turnamen?"
                    description="Semua kategori harus sudah selesai."
                    pending={mutation.pending}
                    onConfirm={() => transition("complete")}
                  />
                )}
                {!["COMPLETED", "CANCELLED"].includes(tournament.status) && (
                  <div className="mt-2 border-t border-slate-100 pt-3">
                    <ReasonAction
                      label="Batalkan turnamen"
                      title="Batalkan turnamen?"
                      description="Tindakan penting ini dicatat di log."
                      variant="destructive"
                      pending={mutation.pending}
                      onConfirm={(reason) => reasonTransition("cancel", reason)}
                    />
                  </div>
                )}
                {["COMPLETED", "CANCELLED"].includes(tournament.status) && (
                  <ReasonAction
                    label="Buka kembali"
                    title="Buka kembali turnamen?"
                    description="Tindakan ini dicatat di log dan bisa memengaruhi proses selanjutnya."
                    pending={mutation.pending}
                    onConfirm={(reason) => reasonTransition("reopen", reason)}
                  />
                )}
                {tournament.status === "CANCELLED" && (
                  <div className="mt-2 space-y-2 border-t border-red-100 pt-3">
                    <p className="text-xs leading-relaxed text-slate-600">
                      Turnamen yang sudah dibatalkan bisa dihapus permanen. Kategori, tim, pendaftaran, partai, skor, dan
                      lapangannya ikut terhapus dan tidak bisa dikembalikan. Pemain di direktori tetap ada.
                    </p>
                    <ReasonAction
                      label="Hapus permanen"
                      title="Hapus turnamen ini permanen?"
                      description={`${tournament.name} beserta seluruh isinya dihapus dari server dan tidak bisa dikembalikan. Catatan penghapusannya tetap tersimpan di log.`}
                      variant="destructive"
                      confirmText={tournament.name}
                      pending={mutation.pending}
                      onConfirm={async (reason) => {
                        const result = await mutation.run(
                          () => adminApi.tournaments.purge(api, tournamentId, reason),
                          "Turnamen dihapus permanen.",
                        );
                        if (result) router.push("/admin/tournaments");
                      }}
                    />
                  </div>
                )}
                {tournament.status === "DRAFT" && (
                  <ConfirmAction
                    label="Hapus"
                    title="Hapus draf turnamen?"
                    description="Draf turnamen beserta isinya akan dihapus permanen."
                    variant="destructive"
                    pending={mutation.pending}
                    onConfirm={async () => {
                      const result = await mutation.run(
                        () => adminApi.tournaments.remove(api, tournamentId),
                        "Turnamen dihapus.",
                      );
                      if (result) router.push("/admin/tournaments");
                    }}
                  />
                )}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Jadwal</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-slate-600">
              <p className="flex items-center gap-2">
                <CalendarRange className="size-4" />
                {tournament.startDate ?? "Tanggal mulai belum diisi"}
                {tournament.endDate ? ` – ${tournament.endDate}` : ""}
              </p>
              <p>{tournament.venue ?? "Tempat belum diisi"}</p>
              <p>{tournament.categoryCount} kategori</p>
              <p>
                Perkiraan {tournament.matchDurationMinutes} menit per
                pertandingan
              </p>
            </CardContent>
          </Card>
          <PublicLiveSwitch tournamentId={tournamentId} />
        </div>
      </div>
    </>
  );
}

function WorkspaceLink({
  href,
  icon,
  label,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <Link
      href={href}
      className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 font-semibold text-slate-800 shadow-sm hover:border-brand-300"
    >
      {icon}
      {label}
    </Link>
  );
}
