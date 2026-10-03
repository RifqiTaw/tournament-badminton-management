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
      });
  }, [resource.data]);

  if (resource.loading) return <LoadingState label="Loading tournament…" />;
  if (resource.error || !resource.data)
    return (
      <div className="space-y-3">
        <ErrorState description={errorMessage(resource.error)} />
        <Button onClick={() => void resource.reload()}>Retry</Button>
      </div>
    );
  const tournament = resource.data;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const body = Object.fromEntries(
      Object.entries(form).filter(([, value]) => value !== ""),
    );
    const parsed = updateTournamentRequestSchema.safeParse(body);
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(parsed.error.issues[0]?.message ?? "Invalid tournament"),
          ),
        "",
      );
      return;
    }
    const updated = await mutation.run(
      () => adminApi.tournaments.update(api, tournamentId, parsed.data),
      "Tournament details saved.",
    );
    if (updated) resource.setData(updated);
  }

  async function transition(
    action: "publish" | "close-registration" | "start" | "complete",
  ) {
    const updated = await mutation.run(
      () => adminApi.tournaments.transition(api, tournamentId, action),
      `Tournament moved to ${action.replace("-", " ")}.`,
    );
    if (updated) resource.setData(updated);
  }

  async function reasonTransition(action: "cancel" | "reopen", reason: string) {
    const updated = await mutation.run(
      () =>
        action === "cancel"
          ? adminApi.tournaments.cancel(api, tournamentId, { reason })
          : adminApi.tournaments.reopen(api, tournamentId, { reason }),
      `Tournament ${action === "cancel" ? "cancelled" : "reopened"}.`,
    );
    if (updated) resource.setData(updated);
  }

  return (
    <>
      <PageHeading
        eyebrow="Tournament"
        title={tournament.name}
        description={`${tournament.slug} · ${tournament.timezone}`}
        action={<Badge>{tournament.status.replaceAll("_", " ")}</Badge>}
      />
      {tournament.tms && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
          <p>
            Registrations come from TMS event #{tournament.tms.eventId} · last
            synced {new Date(tournament.tms.lastSyncedAt).toLocaleString()}.
            Refresh to pull new payments, pairs and withdrawals.
          </p>
          <TmsSyncDialog
            communityId={tournament.communityId}
            eventId={tournament.tms.eventId}
            eventName={tournament.name}
            onSynced={() => void resource.reload()}
            trigger={
              <Button size="sm" variant="outline">
                <RefreshCw className="size-4" />
                Refresh from TMS
              </Button>
            }
          />
        </div>
      )}
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <WorkspaceLink
          href={`/admin/tournaments/${tournamentId}/categories`}
          icon={<Settings2 className="size-5" />}
          label="Categories & competition"
        />
        <WorkspaceLink
          href={`/admin/tournaments/${tournamentId}/courts`}
          icon={<MapPin className="size-5" />}
          label="Courts"
        />
        <WorkspaceLink
          href={`/admin/matches?tournamentId=${tournamentId}`}
          icon={<ListChecks className="size-5" />}
          label="Matches"
        />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader>
            <CardTitle>Tournament details</CardTitle>
            <CardDescription>
              Editable fields are validated with the shared request contract.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={save}>
              <Field label="Name">
                <Input
                  disabled={tournament.status === "COMPLETED"}
                  value={form.name}
                  onChange={(event) =>
                    setForm({ ...form, name: event.target.value })
                  }
                />
              </Field>
              <Field label="Description">
                <Textarea
                  disabled={tournament.status === "COMPLETED"}
                  value={form.description}
                  onChange={(event) =>
                    setForm({ ...form, description: event.target.value })
                  }
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Start date">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    type="date"
                    value={form.startDate}
                    onChange={(event) =>
                      setForm({ ...form, startDate: event.target.value })
                    }
                  />
                </Field>
                <Field label="End date">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    type="date"
                    value={form.endDate}
                    onChange={(event) =>
                      setForm({ ...form, endDate: event.target.value })
                    }
                  />
                </Field>
                <Field label="Venue">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    value={form.venue}
                    onChange={(event) =>
                      setForm({ ...form, venue: event.target.value })
                    }
                  />
                </Field>
                <Field label="Organiser">
                  <Input
                    disabled={tournament.status === "COMPLETED"}
                    value={form.organizerName}
                    onChange={(event) =>
                      setForm({ ...form, organizerName: event.target.value })
                    }
                  />
                </Field>
              </div>
              <Field label="Timezone">
                <Input
                  disabled={tournament.status === "COMPLETED"}
                  value={form.timezone}
                  onChange={(event) =>
                    setForm({ ...form, timezone: event.target.value })
                  }
                />
              </Field>
              <Feedback error={mutation.error} success={mutation.success} />
              <Button
                disabled={mutation.pending || tournament.status === "COMPLETED"}
                type="submit"
              >
                {mutation.pending ? "Saving…" : "Save details"}
              </Button>
            </form>
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Lifecycle</CardTitle>
              <CardDescription>
                Every transition is revalidated by the server.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {tournament.status === "DRAFT" && (
                <ConfirmAction
                  label="Publish"
                  title="Open registration?"
                  description="Categories will move into registration state."
                  pending={mutation.pending}
                  onConfirm={() => transition("publish")}
                />
              )}
              {tournament.status === "REGISTRATION_OPEN" && (
                <ConfirmAction
                  label="Close registration"
                  title="Close registration?"
                  description="New registration work should be completed first."
                  pending={mutation.pending}
                  onConfirm={() => transition("close-registration")}
                />
              )}
              {tournament.status === "REGISTRATION_CLOSED" && (
                <ConfirmAction
                  label="Start tournament"
                  title="Start tournament?"
                  description="The server verifies category readiness and minimum teams."
                  pending={mutation.pending}
                  onConfirm={() => transition("start")}
                />
              )}
              {tournament.status === "IN_PROGRESS" && (
                <ConfirmAction
                  label="Complete"
                  title="Complete tournament?"
                  description="All categories must already be complete."
                  pending={mutation.pending}
                  onConfirm={() => transition("complete")}
                />
              )}
              {!["COMPLETED", "CANCELLED"].includes(tournament.status) && (
                <ReasonAction
                  label="Cancel"
                  title="Cancel tournament?"
                  description="This consequential action is audited."
                  variant="destructive"
                  pending={mutation.pending}
                  onConfirm={(reason) => reasonTransition("cancel", reason)}
                />
              )}
              {["COMPLETED", "CANCELLED"].includes(tournament.status) && (
                <ReasonAction
                  label="Reopen"
                  title="Reopen tournament?"
                  description="Reopening is audited and may affect downstream operations."
                  pending={mutation.pending}
                  onConfirm={(reason) => reasonTransition("reopen", reason)}
                />
              )}
              {tournament.status === "DRAFT" && (
                <ConfirmAction
                  label="Delete"
                  title="Delete draft tournament?"
                  description="This permanently removes the draft and its draft-only children."
                  variant="destructive"
                  pending={mutation.pending}
                  onConfirm={async () => {
                    const result = await mutation.run(
                      () => adminApi.tournaments.remove(api, tournamentId),
                      "Tournament deleted.",
                    );
                    if (result) router.push("/admin/tournaments");
                  }}
                />
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Schedule</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-slate-600">
              <p className="flex items-center gap-2">
                <CalendarRange className="size-4" />
                {tournament.startDate ?? "Start date not set"}
                {tournament.endDate ? ` – ${tournament.endDate}` : ""}
              </p>
              <p>{tournament.venue ?? "Venue not set"}</p>
              <p>
                {tournament.categoryCount} categor
                {tournament.categoryCount === 1 ? "y" : "ies"}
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
