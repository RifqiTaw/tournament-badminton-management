"use client";

import {
  createCourtRequestSchema,
  updateCourtRequestSchema,
  type Court,
} from "@tournament/contracts";
import { Info, Plus, Save } from "lucide-react";
import { useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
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
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { courtStatusLabel } from "@/lib/labels";
import { cn } from "@/lib/utils";

export function CourtsView({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(
    () => adminApi.courts.list(api, tournamentId).then((result) => result.data),
    [api, tournamentId],
  );
  const mutation = useAdminMutation();
  const [name, setName] = useState("");
  const [displayOrder, setDisplayOrder] = useState("0");
  if (resource.loading) return <LoadingState label="Memuat lapangan…" />;
  if (resource.error)
    return <ErrorState description={errorMessage(resource.error)} />;

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createCourtRequestSchema.safeParse({
      name: name.trim(),
      displayOrder: Number(displayOrder),
    });
    if (!parsed.success) {
      await mutation.run(
        () => Promise.reject(new Error(courtIssue(parsed.error.issues[0]))),
        "",
      );
      return;
    }
    const created = await mutation.run(
      () => adminApi.courts.create(api, tournamentId, parsed.data),
      "Lapangan ditambahkan.",
    );
    if (created) {
      resource.setData([...(resource.data ?? []), created]);
      setName("");
      setDisplayOrder(String(created.displayOrder + 1));
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="Operasional turnamen"
        title="Lapangan"
        description="Kelola ketersediaan dan urutan lapangan. Lapangan berstatus “Ditutup” tidak bisa dipakai untuk pertandingan, dan jadwal yang bentrok di lapangan yang sama ditolak."
      />
      <Card className="mb-5">
        <CardHeader>
          <CardTitle>Tambah lapangan</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={create}
          >
            <div className="flex-1">
              <Field label="Nama lapangan">
                <Input
                  placeholder={`Lapangan ${(resource.data?.length ?? 0) + 1}`}
                  required
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
            </div>
            <div className="w-full sm:w-36">
              <Field label="Urutan tampil">
                <Input
                  min="0"
                  type="number"
                  value={displayOrder}
                  onChange={(event) => setDisplayOrder(event.target.value)}
                />
              </Field>
            </div>
            <Button disabled={mutation.pending || name.trim() === ""}>
              <Plus className="size-4" />
              Tambah lapangan
            </Button>
          </form>
          <div className="mt-3">
            <Feedback error={mutation.error} success={mutation.success} />
          </div>
        </CardContent>
      </Card>
      {resource.data?.length === 0 ? (
        <EmptyState title="Belum ada lapangan" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {resource.data?.map((court) => (
            <CourtCard
              key={court.id}
              court={court}
              pending={mutation.pending}
              onUpdate={async (body) => {
                const updated = await mutation.run(
                  () => adminApi.courts.update(api, court.id, body),
                  "Lapangan diperbarui.",
                );
                if (updated)
                  resource.setData(
                    (resource.data ?? []).map((item) =>
                      item.id === court.id ? updated : item,
                    ),
                  );
              }}
              onDelete={async () => {
                const result = await mutation.run(
                  () => adminApi.courts.remove(api, court.id),
                  "Lapangan dihapus.",
                );
                if (result)
                  resource.setData(
                    (resource.data ?? []).filter(
                      (item) => item.id !== court.id,
                    ),
                  );
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}

function CourtCard({
  court,
  pending,
  onUpdate,
  onDelete,
}: {
  court: Court;
  pending: boolean;
  onUpdate: (body: {
    name?: string;
    displayOrder?: number;
    status?: Court["status"];
  }) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [name, setName] = useState(court.name);
  const [order, setOrder] = useState(String(court.displayOrder));
  const [status, setStatus] = useState(court.status);
  const [invalid, setInvalid] = useState<string | null>(null);
  async function save() {
    setInvalid(null);
    const parsed = updateCourtRequestSchema.safeParse({
      name: name.trim(),
      displayOrder: Number(order),
      status,
    });
    if (parsed.success) await onUpdate(parsed.data);
    else setInvalid(courtIssue(parsed.error.issues[0]));
  }
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden rounded-3xl border-slate-200 shadow-sm motion-safe:transition-shadow hover:shadow-md">
      <CardHeader className="relative border-b border-slate-100 bg-gradient-to-br from-slate-50 via-white to-brand-50/40 p-5">
        <div aria-hidden="true" className={cn("absolute inset-x-0 top-0 h-1", court.status === "AVAILABLE" ? "bg-brand-500" : court.status === "IN_USE" ? "bg-sky-500" : "bg-slate-400")} />
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Lapangan turnamen</span>
          <Badge
            className={cn("gap-1.5", court.status === "AVAILABLE" ? "bg-brand-100 text-brand-800" : court.status === "IN_USE" ? "bg-sky-100 text-sky-800" : "bg-slate-200 text-slate-700")}
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
            {courtStatusLabel[court.status]}
          </Badge>
        </div>
        <div className="flex items-center gap-3">
          <div aria-hidden="true" className={cn("flex h-14 w-16 shrink-0 items-center justify-center rounded-xl border", court.status === "AVAILABLE" ? "border-brand-200 bg-brand-50 text-brand-600" : court.status === "IN_USE" ? "border-sky-200 bg-sky-50 text-sky-600" : "border-slate-200 bg-slate-100 text-slate-400")}>
            <svg viewBox="0 0 56 40" fill="none" className="h-9 w-12" stroke="currentColor" strokeWidth="1.5">
              <path d="M3 3h50v34H3zM8 3v34M48 3v34M3 20h50M17 3v34M39 3v34M17 10h22M17 30h22" />
              <path d="M28 1v38" strokeDasharray="2 2" />
            </svg>
          </div>
          <div className="min-w-0">
            <CardTitle className="break-words text-xl">{court.name}</CardTitle>
            <CardDescription className="mt-1 text-xs">Urutan tampil <span className="font-semibold tabular-nums text-slate-700">{court.displayOrder}</span></CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-4 p-5">
        <Field label="Nama">
          <Input
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Urutan" hint="Angka kecil tampil lebih dulu.">
            <Input
              min="0"
              step="1"
              type="number"
              value={order}
              onChange={(event) => setOrder(event.target.value)}
            />
          </Field>
          <Field label="Status">
            <select
              className={selectClassName}
              value={status}
              onChange={(event) =>
                setStatus(event.target.value as Court["status"])
              }
            >
              <option value="AVAILABLE">{courtStatusLabel.AVAILABLE}</option>
              <option value="IN_USE">{courtStatusLabel.IN_USE}</option>
              <option value="UNAVAILABLE">
                {courtStatusLabel.UNAVAILABLE}
              </option>
            </select>
          </Field>
        </div>
        {status === "UNAVAILABLE" && (
          <p className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
            <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
            Lapangan yang ditutup tidak muncul sebagai pilihan saat menjadwalkan
            dan pertandingan di lapangan ini tidak bisa dimulai.
            </span>
          </p>
        )}
        <Feedback error={invalid} />
        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
          <Button className="min-h-10 flex-1 gap-2" size="sm" disabled={pending} onClick={() => void save()}>
            <Save aria-hidden="true" className="size-4" />
            Simpan
          </Button>
          <ConfirmAction
            label="Hapus"
            title="Hapus lapangan?"
            description="Lapangan tidak bisa dihapus selama masih dipakai pertandingan yang belum selesai."
            variant="destructive"
            pending={pending}
            onConfirm={onDelete}
          />
        </div>
      </CardContent>
    </Card>
  );
}

/** Turns a schema issue into a sentence that names the field instead of a bare "Must not be blank". */
function courtIssue(
  issue: { path: PropertyKey[]; message: string } | undefined,
) {
  if (!issue) return "Data lapangan tidak valid.";
  if (issue.path[0] === "name")
    return "Nama lapangan wajib diisi (maks. 60 karakter).";
  if (issue.path[0] === "displayOrder")
    return "Urutan tampil harus bilangan bulat 0 atau lebih.";
  return issue.message;
}
