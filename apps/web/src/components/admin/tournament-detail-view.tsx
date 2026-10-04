"use client";

import { updateTournamentRequestSchema } from "@tournament/contracts";
import {
  CalendarRange,
  ListChecks,
  MapPin,
  RefreshCw,
  Settings2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { ConfirmAction, ReasonAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field } from "@/components/admin/form-field";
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
  const [form, setForm] = useState({
    name: "",
    description: "",
    startDate: "",
    endDate: "",
    venue: "",
    organizerName: "",
    timezone: "",
    matchDurationMinutes: "30",
  });
  useEffect(() => {
    if (resource.data)
      setForm({
        name: resource.data.name,
        description: resource.data.description ?? "",
        startDate: resource.data.startDate ?? "",
        endDate: resource.data.endDate ?? "",
        venue: resource.data.venue ?? "",
        organizerName: resource.data.organizerName ?? "",
        timezone: resource.data.timezone,
        matchDurationMinutes: String(resource.data.matchDurationMinutes),
      });
  }, [resource.data]);

  if (resource.loading) return <LoadingState label="Memuat turnamen…" />;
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
                : (parsed.error.issues[0]?.message ?? "Data turnamen tidak valid"),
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
    if (updated) resource.setData(updated);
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
        action={<Badge>{tournamentStatusLabel[tournament.status]}</Badge>}
      />
      {tournament.tms && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
          <p>
            Pendaftaran berasal dari event TMS #{tournament.tms.eventId} ·
            terakhir diperbarui{" "}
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
                Perbarui dari TMS
              </Button>
            }
          />
        </div>
      )}
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <WorkspaceLink
          href={`/admin/tournaments/${tournamentId}/categories`}
          icon={<Settings2 className="size-5" />}
          label="Kategori & kompetisi"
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
                    setForm({ ...form, name: event.target.value })
                  }
                />
              </Field>
              <Field label="Deskripsi">
                <Textarea
                  disabled={tournament.status === "COMPLETED"}
                  value={form.description}
                  onChange={(event) =>
                    setForm({ ...form, description: event.target.value })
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
                      setForm({ ...form, startDate: event.target.value })
                    }
                  />
                </Field>
                <Field label="Tanggal selesai">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    type="date"
                    value={form.endDate}
                    onChange={(event) =>
                      setForm({ ...form, endDate: event.target.value })
                    }
                  />
                </Field>
                <Field label="Tempat">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    value={form.venue}
                    onChange={(event) =>
                      setForm({ ...form, venue: event.target.value })
                    }
                  />
                </Field>
                <Field label="Penyelenggara">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    value={form.organizerName}
                    onChange={(event) =>
                      setForm({ ...form, organizerName: event.target.value })
                    }
                  />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Zona waktu">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    value={form.timezone}
                    onChange={(event) =>
                      setForm({ ...form, timezone: event.target.value })
                    }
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
                      setForm({
                        ...form,
                        matchDurationMinutes: event.target.value,
                      })
                    }
                  />
                </Field>
              </div>
              <Feedback error={mutation.error} success={mutation.success} />
              <Button
                disabled={mutation.pending || tournament.status === "COMPLETED"}
                type="submit"
              >
                {mutation.pending ? "Menyimpan…" : "Simpan detail"}
              </Button>
            </form>
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Tahapan turnamen</CardTitle>
              <CardDescription>
                Setiap perpindahan tahap dicek ulang oleh server.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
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
                <ReasonAction
                  label="Batalkan turnamen"
                  title="Batalkan turnamen?"
                  description="Tindakan penting ini dicatat di log."
                  variant="destructive"
                  pending={mutation.pending}
                  onConfirm={(reason) => reasonTransition("cancel", reason)}
                />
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
      className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 font-semibold text-slate-800 shadow-sm hover:border-emerald-300"
    >
      {icon}
      {label}
    </Link>
  );
}
