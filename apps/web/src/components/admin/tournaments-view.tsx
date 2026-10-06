"use client";

import {
  createTournamentRequestSchema,
  type TournamentSummary,
} from "@tournament/contracts";
import { ArrowRight, CloudDownload, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/components/auth/auth-provider";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { dateRange } from "@/lib/dates";
import { tournamentStatusLabel } from "@/lib/labels";

export function TournamentsView() {
  const { api, currentCommunityId } = useAuth();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const resource = useAdminResource(
    () =>
      currentCommunityId
        ? adminApi.tournaments
            .list(
              api,
              query
                ? { communityId: currentCommunityId, q: query }
                : { communityId: currentCommunityId },
            )
            .then((result) => result.data)
        : Promise.resolve([]),
    [api, currentCommunityId, query],
  );
  const create = useAdminMutation();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    name: "",
    slug: "",
    description: "",
    startDate: "",
    endDate: "",
    venue: "",
    organizerName: "",
    timezone: "Asia/Makassar",
  });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!currentCommunityId) return;
    const parsed = createTournamentRequestSchema.safeParse({
      ...Object.fromEntries(
        Object.entries(form).filter(([, value]) => value !== ""),
      ),
      communityId: currentCommunityId,
    });
    if (!parsed.success) {
      await create.run(
        () =>
          Promise.reject(
            new Error(parsed.error.issues[0]?.message ?? "Data turnamen tidak valid"),
          ),
        "",
      );
      return;
    }
    const created = await create.run(
      () => adminApi.tournaments.create(api, parsed.data),
      "Turnamen dibuat.",
    );
    if (created) {
      setOpen(false);
      router.push(`/admin/tournaments/${created.id}`);
    }
  }

  if (!currentCommunityId)
    return (
      <>
        <PageHeading
          eyebrow="Administrator"
          title="Turnamen"
          description="Buat turnamen, pantau tahapannya, dan buka ruang kerja setiap kompetisi."
        />
        <EmptyState
          title="Belum memilih komunitas"
          description="Pilih atau buat komunitas sebelum mengelola turnamen."
        />
      </>
    );

  return (
    <>
      <PageHeading
        eyebrow="Administrator"
        title="Turnamen"
        description="Buat turnamen, pantau tahapannya, dan buka ruang kerja setiap kompetisi."
        action={
          <div className="flex flex-wrap gap-2">
            <TmsSyncDialog
              communityId={currentCommunityId}
              onSynced={() => void resource.reload()}
              trigger={
                <Button variant="outline">
                  <CloudDownload className="size-4" />
                  Sinkronisasi
                </Button>
              }
            />
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="size-4" />
                  Turnamen baru
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Buat turnamen</DialogTitle>
                  <DialogDescription>
                    Turnamen dimulai sebagai draf. Tambahkan kategori sebelum
                    membuka pendaftaran.
                  </DialogDescription>
                </DialogHeader>
                <form
                  className="max-h-[70vh] space-y-4 overflow-y-auto px-1"
                  onSubmit={submit}
                >
                  <Field label="Nama">
                    <Input
                      value={form.name}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          name: event.target.value,
                          slug:
                            form.slug ||
                            event.target.value
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, "-")
                              .replace(/^-|-$/g, ""),
                        })
                      }
                    />
                  </Field>
                  <Field label="Alamat (slug)" hint="Dipakai di link publik, mis. turnamen-agustus-2026.">
                    <Input
                      value={form.slug}
                      onChange={(event) =>
                        setForm({ ...form, slug: event.target.value })
                      }
                    />
                  </Field>
                  <Field label="Deskripsi">
                    <Textarea
                      value={form.description}
                      onChange={(event) =>
                        setForm({ ...form, description: event.target.value })
                      }
                    />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Tanggal mulai">
                      <Input
                        type="date"
                        value={form.startDate}
                        onChange={(event) =>
                          setForm({ ...form, startDate: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="Tanggal selesai">
                      <Input
                        type="date"
                        value={form.endDate}
                        onChange={(event) =>
                          setForm({ ...form, endDate: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="Tempat">
                      <Input
                        value={form.venue}
                        onChange={(event) =>
                          setForm({ ...form, venue: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="Penyelenggara">
                      <Input
                        value={form.organizerName}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            organizerName: event.target.value,
                          })
                        }
                      />
                    </Field>
                  </div>
                  <Field label="Zona waktu">
                    <Input
                      value={form.timezone}
                      onChange={(event) =>
                        setForm({ ...form, timezone: event.target.value })
                      }
                    />
                  </Field>
                  <Feedback error={create.error} success={create.success} />
                  <Button
                    className="w-full"
                    disabled={create.pending}
                    type="submit"
                  >
                    {create.pending ? "Membuat…" : "Buat turnamen"}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        }
      />
      <div className="mb-5 flex max-w-md items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-3 size-4 text-slate-400" />
          <Input
            className="pl-9"
            placeholder="Cari turnamen"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>
      {resource.loading ? (
        <LoadingState label="Memuat turnamen…" />
      ) : resource.error ? (
        <div className="space-y-3">
          <ErrorState description={errorMessage(resource.error)} />
          <Button onClick={() => void resource.reload()}>Coba lagi</Button>
        </div>
      ) : resource.data?.length === 0 ? (
        <EmptyState
          title="Belum ada turnamen"
          description="Buat turnamen pertama untuk mulai mengatur kategori dan pendaftaran."
        />
      ) : (
        <TournamentTable tournaments={resource.data ?? []} />
      )}
    </>
  );
}

function TournamentTable({
  tournaments,
}: {
  tournaments: TournamentSummary[];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Semua turnamen</CardTitle>
        <CardDescription>{tournaments.length} turnamen</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nama</TableHead>
              <TableHead className="hidden sm:table-cell">Status</TableHead>
              <TableHead className="hidden lg:table-cell">Tanggal</TableHead>
              <TableHead className="hidden lg:table-cell">Tempat</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tournaments.map((tournament) => (
              <TableRow key={tournament.id}>
                <TableCell>
                  <p className="font-semibold">{tournament.name}</p>
                  <p className="text-xs text-slate-500">{tournament.slug}</p>
                  {/* Below lg the date and venue columns are hidden, so they ride under the name. */}
                  <p className="mt-1 text-xs text-slate-500 lg:hidden">
                    {dateRange(tournament.startDate, tournament.endDate)}
                    {tournament.venue ? ` · ${tournament.venue}` : ""}
                  </p>
                  <Badge variant="outline" className="mt-1.5 sm:hidden">
                    {tournamentStatusLabel[tournament.status]}
                  </Badge>
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <Badge variant="outline">
                    {tournamentStatusLabel[tournament.status]}
                  </Badge>
                </TableCell>
                <TableCell className="hidden whitespace-nowrap lg:table-cell">
                  {dateRange(tournament.startDate, tournament.endDate)}
                </TableCell>
                <TableCell className="hidden lg:table-cell">{tournament.venue ?? "Belum diisi"}</TableCell>
                <TableCell className="text-right">
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/admin/tournaments/${tournament.id}`} aria-label={`Detail ${tournament.name}`}>
                      <span className="hidden sm:inline">Detail</span>
                      <ArrowRight className="size-4" />
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
