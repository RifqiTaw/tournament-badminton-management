"use client";

import {
  createRegistrationRequestSchema,
  updateTeamRequestSchema,
  type AdminCategoryDetail,
  type AdminTeam,
  type PlayerDirectorySummary,
  type Registration,
  type RegistrationPlayerSnapshot,
} from "@tournament/contracts";
import { useState } from "react";

import { ConfirmAction, ReasonAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { PlayerPicker } from "@/components/admin/player-directory";
import { useAuth } from "@/components/auth/auth-provider";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";

interface RegistrationData {
  communityId: string;
  registrations: Registration[];
  teams: AdminTeam[];
}

function snapshotText(player: RegistrationPlayerSnapshot): string {
  return [
    player.displayName || player.fullName,
    player.gradeLabel,
    player.club?.name,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function RegistrationsTeams({
  api,
  category,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
}) {
  const { communities } = useAuth();
  const resource = useAdminResource(async (): Promise<RegistrationData> => {
    // The acting community for directory search and quick-create is the one that
    // organises this tournament (Category -> Tournament), not the workspace selector.
    const [tournament, registrations, teams] = await Promise.all([
      adminApi.tournaments.get(api, category.tournamentId),
      adminApi.registrations.list(api, category.id),
      adminApi.teams.list(api, category.id),
    ]);
    return {
      communityId: tournament.communityId,
      registrations: registrations.data,
      teams: teams.data,
    };
  }, [api, category.id, category.tournamentId]);
  useRealtimeInvalidation({ scope: "CATEGORY", id: category.id }, () => {
    void resource.reload();
  });
  const mutation = useAdminMutation();
  const [playerOne, setPlayerOne] = useState<PlayerDirectorySummary | null>(
    null,
  );
  const [playerTwo, setPlayerTwo] = useState<PlayerDirectorySummary | null>(
    null,
  );
  const [form, setForm] = useState({ paymentStatus: "UNPAID", notes: "" });

  if (resource.loading && !resource.data)
    return <LoadingState label="Loading registrations and teams…" />;
  if (resource.error || !resource.data)
    return <ErrorState description={errorMessage(resource.error)} />;
  const data = resource.data;
  const communityName =
    communities.find((community) => community.id === data.communityId)?.name ??
    "this community";

  async function addRegistration(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createRegistrationRequestSchema.safeParse({
      playerOneId: playerOne?.id ?? "",
      playerTwoId: playerTwo?.id,
      paymentStatus: form.paymentStatus,
      notes: form.notes || undefined,
    });
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.message ??
                "Select the player(s) to register",
            ),
          ),
        "",
      );
      return;
    }
    // A player created in this flow is kept (and stays selected) even if this fails.
    const created = await mutation.run(
      () => adminApi.registrations.create(api, category.id, parsed.data),
      "Registration added.",
    );
    if (created) {
      resource.setData({
        ...data,
        registrations: [...data.registrations, created],
      });
      setPlayerOne(null);
      setPlayerTwo(null);
      setForm({ paymentStatus: "UNPAID", notes: "" });
    }
  }

  async function registrationAction(
    registration: Registration,
    action: "confirm" | "waitlist" | "cancel" | "refresh",
  ) {
    const operations = {
      confirm: () => adminApi.registrations.confirm(api, registration.id),
      waitlist: () => adminApi.registrations.waitlist(api, registration.id),
      cancel: () => adminApi.registrations.cancel(api, registration.id),
      refresh: () =>
        adminApi.registrations.refreshSnapshot(api, registration.id),
    };
    const messages = {
      confirm: "Registration confirmed.",
      waitlist: "Registration waitlisted.",
      cancel: "Registration cancelled.",
      refresh: "Player details refreshed from the master directory.",
    };
    const changed = await mutation.run(operations[action], messages[action]);
    if (changed) await resource.reload();
  }

  async function reject(registration: Registration, reason: string) {
    const changed = await mutation.run(
      () => adminApi.registrations.reject(api, registration.id, reason),
      "Registration rejected.",
    );
    if (changed) await resource.reload();
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Add registration</CardTitle>
          <CardDescription>
            Search the master directory — any community&apos;s player can be
            registered. The API enforces singles/doubles membership and
            duplicate-player constraints.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={addRegistration}>
            <div className="grid gap-4 lg:grid-cols-2">
              <PlayerPicker
                api={api}
                communityId={data.communityId}
                communityName={communityName}
                label="Player one"
                value={playerOne}
                onChange={setPlayerOne}
                excludeIds={playerTwo ? [playerTwo.id] : []}
              />
              {category.discipline === "DOUBLES" && (
                <PlayerPicker
                  api={api}
                  communityId={data.communityId}
                  communityName={communityName}
                  label="Player two"
                  value={playerTwo}
                  onChange={setPlayerTwo}
                  excludeIds={playerOne ? [playerOne.id] : []}
                />
              )}
            </div>
            <div className="grid gap-4 lg:grid-cols-[160px_1fr_200px]">
              <Field label="Payment">
                <select
                  className={selectClassName}
                  value={form.paymentStatus}
                  onChange={(event) =>
                    setForm({ ...form, paymentStatus: event.target.value })
                  }
                >
                  <option value="UNPAID">Unpaid</option>
                  <option value="PAID">Paid</option>
                  <option value="WAIVED">Waived</option>
                </select>
              </Field>
              <Field label="Notes">
                <Textarea
                  className="min-h-20"
                  value={form.notes}
                  onChange={(event) =>
                    setForm({ ...form, notes: event.target.value })
                  }
                />
              </Field>
              <div className="flex items-end">
                <Button
                  className="w-full"
                  disabled={mutation.pending}
                  type="submit"
                >
                  {mutation.pending ? "Adding…" : "Add registration"}
                </Button>
              </div>
            </div>
          </form>
          <div className="mt-4">
            <Feedback error={mutation.error} success={mutation.success} />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Registrations</CardTitle>
          <CardDescription>
            {data.registrations.length} submitted registration
            {data.registrations.length === 1 ? "" : "s"} · player details are
            frozen as submitted
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.registrations.some(
            (registration) => registration.importedFrom === "TMS",
          ) && (
            <p className="mb-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
              Registrations marked <strong>TMS</strong> are managed in the TMS
              app: payments, pair changes and withdrawals arrive with the next
              &ldquo;Refresh from TMS&rdquo; on the tournament page. Withdraw
              them in TMS — one cancelled only here is added again on refresh
              while TMS still confirms it.
            </p>
          )}
          {data.registrations.length === 0 ? (
            <EmptyState title="No registrations" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Players</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.registrations.map((registration) => (
                  <TableRow key={registration.id}>
                    <TableCell>
                      {registration.players.map(snapshotText).join(" / ")}
                      {registration.importedFrom === "TMS" && (
                        <Badge className="ml-2" variant="secondary">
                          TMS
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{registration.status}</Badge>
                    </TableCell>
                    <TableCell>{registration.paymentStatus}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-2">
                        {["PENDING", "WAITLISTED"].includes(
                          registration.status,
                        ) && (
                          <ConfirmAction
                            label="Confirm"
                            title="Confirm registration?"
                            description="This materialises the team and freezes its members' event details."
                            pending={mutation.pending}
                            onConfirm={() =>
                              registrationAction(registration, "confirm")
                            }
                          />
                        )}
                        {["PENDING", "WAITLISTED"].includes(
                          registration.status,
                        ) && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={mutation.pending}
                            onClick={() =>
                              void registrationAction(registration, "refresh")
                            }
                          >
                            Refresh player details
                          </Button>
                        )}
                        {registration.status === "PENDING" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={mutation.pending}
                            onClick={() =>
                              void registrationAction(registration, "waitlist")
                            }
                          >
                            Waitlist
                          </Button>
                        )}
                        {!["REJECTED", "CANCELLED", "CONFIRMED"].includes(
                          registration.status,
                        ) && (
                          <ReasonAction
                            label="Reject"
                            title="Reject registration?"
                            description="The reason is recorded on the registration."
                            variant="destructive"
                            pending={mutation.pending}
                            onConfirm={(reason) => reject(registration, reason)}
                          />
                        )}
                        {!["REJECTED", "CANCELLED"].includes(
                          registration.status,
                        ) && (
                          <ConfirmAction
                            label="Cancel"
                            title="Cancel registration?"
                            description="Confirmed teams can only be cancelled before they have played."
                            variant="destructive"
                            pending={mutation.pending}
                            onConfirm={() =>
                              registrationAction(registration, "cancel")
                            }
                          />
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <TeamsTable
        api={api}
        teams={data.teams}
        pending={mutation.pending}
        onChanged={() => resource.reload()}
        run={mutation.run}
      />
    </div>
  );
}

function TeamsTable({
  api,
  teams,
  pending,
  onChanged,
  run,
}: {
  api: ApiClient;
  teams: AdminTeam[];
  pending: boolean;
  onChanged: () => Promise<unknown>;
  run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Teams and pairs</CardTitle>
        <CardDescription>
          Members come from confirmed registrations; team metadata remains
          editable.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {teams.length === 0 ? (
          <EmptyState
            title="No confirmed teams"
            description="Confirm a registration to materialise its team."
          />
        ) : (
          <div className="space-y-3">
            {teams.map((team) => (
              <TeamRow
                key={team.id}
                api={api}
                team={team}
                pending={pending}
                onChanged={onChanged}
                run={run}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TeamRow({
  api,
  team,
  pending,
  onChanged,
  run,
}: {
  api: ApiClient;
  team: AdminTeam;
  pending: boolean;
  onChanged: () => Promise<unknown>;
  run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    displayName: team.displayName,
    seed: team.seed?.toString() ?? "",
    clubName: team.clubName ?? "",
  });
  async function save() {
    const parsed = updateTeamRequestSchema.safeParse({
      displayName: form.displayName,
      seed: form.seed ? Number(form.seed) : null,
      clubName: form.clubName || null,
    });
    if (!parsed.success) return;
    const result = await run(
      () => adminApi.teams.update(api, team.id, parsed.data),
      "Team updated.",
    );
    if (result) {
      setEditing(false);
      await onChanged();
    }
  }
  async function remove(reason: string, disqualify: boolean) {
    const result = await run(
      () => adminApi.teams.withdraw(api, team.id, reason, disqualify),
      disqualify ? "Team disqualified." : "Team withdrawn.",
    );
    if (result) await onChanged();
  }
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-col justify-between gap-3 sm:flex-row">
        <div>
          <div className="flex items-center gap-2">
            <p className="font-semibold">{team.displayName}</p>
            <Badge
              variant={team.status === "ACTIVE" ? "default" : "destructive"}
            >
              {team.status}
            </Badge>
            {team.seed && <Badge variant="outline">Seed {team.seed}</Badge>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {team.members
              .map(
                (member) =>
                  `${member.position}. ${member.player.displayName || member.player.fullName}`,
              )
              .join(" · ")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditing(!editing)}
          >
            Edit
          </Button>
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Withdraw"
              title="Withdraw team?"
              description="The server determines any affected walkovers."
              pending={pending}
              onConfirm={(reason) => remove(reason, false)}
            />
          )}
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Disqualify"
              title="Disqualify team?"
              description="This consequential action is audited and may affect fixtures."
              variant="destructive"
              pending={pending}
              onConfirm={(reason) => remove(reason, true)}
            />
          )}
        </div>
      </div>
      {editing && (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Field label="Display name">
            <Input
              value={form.displayName}
              onChange={(event) =>
                setForm({ ...form, displayName: event.target.value })
              }
            />
          </Field>
          <Field label="Seed">
            <Input
              min="1"
              type="number"
              value={form.seed}
              onChange={(event) =>
                setForm({ ...form, seed: event.target.value })
              }
            />
          </Field>
          <Field label="Club">
            <Input
              value={form.clubName}
              onChange={(event) =>
                setForm({ ...form, clubName: event.target.value })
              }
            />
          </Field>
          <Button disabled={pending} onClick={() => void save()}>
            Save team
          </Button>
        </div>
      )}
    </div>
  );
}
