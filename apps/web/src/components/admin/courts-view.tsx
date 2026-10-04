"use client";

import {
  createCourtRequestSchema,
  updateCourtRequestSchema,
  type Court,
} from "@tournament/contracts";
import { Plus } from "lucide-react";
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
    <Card>
      <CardHeader>
        <div className="flex justify-between gap-2">
          <CardTitle>{court.name}</CardTitle>
          <Badge
            variant={court.status === "UNAVAILABLE" ? "destructive" : "outline"}
          >
            {courtStatusLabel[court.status]}
          </Badge>
        </div>
        <CardDescription>Urutan {court.displayOrder}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field label="Nama">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Urutan">
            <Input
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
              <option value="UNAVAILABLE">{courtStatusLabel.UNAVAILABLE}</option>
            </select>
          </Field>
        </div>
        {status === "UNAVAILABLE" && (
          <p className="text-xs text-amber-800">
            Lapangan yang ditutup tidak muncul sebagai pilihan saat menjadwalkan
            dan pertandingan di lapangan ini tidak bisa dimulai.
          </p>
        )}
        <Feedback error={invalid} />
        <div className="flex gap-2">
          <Button size="sm" disabled={pending} onClick={() => void save()}>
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
