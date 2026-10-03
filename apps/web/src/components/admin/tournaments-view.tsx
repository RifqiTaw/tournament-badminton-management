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
            new Error(parsed.error.issues[0]?.message ?? "Invalid tournament"),
          ),
        "",
      );
      return;
    }
    const created = await create.run(
      () => adminApi.tournaments.create(api, parsed.data),
      "Tournament created.",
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
          title="Tournaments"
          description="Create tournaments, monitor lifecycle status, and open each competition workspace."
        />
        <EmptyState
          title="No community selected"
          description="Choose or create a community before managing tournaments."
        />
      </>
    );

  return (
    <>
      <PageHeading
        eyebrow="Administrator"
        title="Tournaments"
        description="Create tournaments, monitor lifecycle status, and open each competition workspace."
        action={
          <div className="flex flex-wrap gap-2">
            <TmsSyncDialog
              communityId={currentCommunityId}
              onSynced={() => void resource.reload()}
              trigger={
                <Button variant="outline">
                  <CloudDownload className="size-4" />
                  Sync from TMS
                </Button>
              }
            />
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="size-4" />
                  New tournament
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Create tournament</DialogTitle>
                  <DialogDescription>
                    Start in draft, then add categories before publishing
                    registration.
                  </DialogDescription>
                </DialogHeader>
                <form
                  className="max-h-[70vh] space-y-4 overflow-y-auto px-1"
                  onSubmit={submit}
                >
                  <Field label="Name">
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
                  <Field label="Slug">
                    <Input
                      value={form.slug}
                      onChange={(event) =>
                        setForm({ ...form, slug: event.target.value })
                      }
                    />
                  </Field>
                  <Field label="Description">
                    <Textarea
                      value={form.description}
                      onChange={(event) =>
                        setForm({ ...form, description: event.target.value })
                      }
                    />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Start date">
                      <Input
                        type="date"
                        value={form.startDate}
                        onChange={(event) =>
                          setForm({ ...form, startDate: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="End date">
                      <Input
                        type="date"
                        value={form.endDate}
                        onChange={(event) =>
                          setForm({ ...form, endDate: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="Venue">
                      <Input
                        value={form.venue}
                        onChange={(event) =>
                          setForm({ ...form, venue: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="Organiser">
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
                  <Field label="Timezone">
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
                    {create.pending ? "Creating…" : "Create tournament"}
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
            placeholder="Search tournaments"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>
      {resource.loading ? (
        <LoadingState label="Loading tournaments…" />
      ) : resource.error ? (
        <div className="space-y-3">
          <ErrorState description={errorMessage(resource.error)} />
          <Button onClick={() => void resource.reload()}>Retry</Button>
        </div>
      ) : resource.data?.length === 0 ? (
        <EmptyState
          title="No tournaments yet"
          description="Create the first tournament to begin configuring categories and registrations."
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
        <CardTitle>All tournaments</CardTitle>
        <CardDescription>
          {tournaments.length} tournament{tournaments.length === 1 ? "" : "s"}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Dates</TableHead>
              <TableHead>Venue</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tournaments.map((tournament) => (
              <TableRow key={tournament.id}>
                <TableCell>
                  <p className="font-semibold">{tournament.name}</p>
                  <p className="text-xs text-slate-500">{tournament.slug}</p>
                </TableCell>
                <TableCell>
                  <Badge variant="outline">
                    {tournament.status.replaceAll("_", " ")}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {tournament.startDate ?? "TBA"}
                  {tournament.endDate ? ` – ${tournament.endDate}` : ""}
                </TableCell>
                <TableCell>{tournament.venue ?? "Not set"}</TableCell>
                <TableCell>
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/admin/tournaments/${tournament.id}`}>
                      Detail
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
