"use client";

import {
  createRegistrationRequestSchema,
  createTeamRosterRequestSchema,
  replaceTeamRosterRequestSchema,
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
import {
  paymentStatusLabel,
  registrationStatusLabel,
  teamStatusLabel,
} from "@/lib/labels";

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
    return <LoadingState label="Memuat pendaftaran dan tim…" />;
  if (resource.error || !resource.data)
    return <ErrorState description={errorMessage(resource.error)} />;
  const data = resource.data;
  const communityName =
    communities.find((community) => community.id === data.communityId)?.name ??
    "komunitas ini";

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
                "Pilih pemain yang akan didaftarkan",
            ),
          ),
        "",
      );
      return;
    }
    // A player created in this flow is kept (and stays selected) even if this fails.
    const created = await mutation.run(
      () => adminApi.registrations.create(api, category.id, parsed.data),
      "Pendaftaran ditambahkan.",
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
      confirm: "Pendaftaran dikonfirmasi.",
      waitlist: "Pendaftaran masuk daftar tunggu.",
      cancel: "Pendaftaran dibatalkan.",
      refresh: "Data pemain diperbarui dari direktori pemain.",
    };
    const changed = await mutation.run(operations[action], messages[action]);
    if (changed) await resource.reload();
  }

  async function reject(registration: Registration, reason: string) {
    const changed = await mutation.run(
      () => adminApi.registrations.reject(api, registration.id, reason),
      "Pendaftaran ditolak.",
    );
    if (changed) await resource.reload();
  }

  if (category.competitionMode === "TEAM") {
    return (
      <TeamRosterWorkspace
        api={api}
        category={category}
        teams={data.teams}
        communityId={data.communityId}
        communityName={communityName}
        onChanged={() => resource.reload()}
      />
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Tambah pendaftaran</CardTitle>
          <CardDescription>
            Pilih pemain dari direktori — pemain dari komunitas mana pun bisa
            didaftarkan. Server memastikan jumlah pemain tunggal/ganda benar
            dan tidak ada pemain yang terdaftar dua kali.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={addRegistration}>
            <div className="grid gap-4 lg:grid-cols-2">
              <PlayerPicker
                api={api}
                communityId={data.communityId}
                communityName={communityName}
                label="Pemain 1"
                value={playerOne}
                onChange={setPlayerOne}
                excludeIds={playerTwo ? [playerTwo.id] : []}
              />
              {category.discipline === "DOUBLES" && (
                <PlayerPicker
                  api={api}
                  communityId={data.communityId}
                  communityName={communityName}
                  label="Pemain 2"
                  value={playerTwo}
                  onChange={setPlayerTwo}
                  excludeIds={playerOne ? [playerOne.id] : []}
                />
              )}
            </div>
            <div className="grid gap-4 lg:grid-cols-[160px_1fr_200px]">
              <Field label="Pembayaran">
                <select
                  className={selectClassName}
                  value={form.paymentStatus}
                  onChange={(event) =>
                    setForm({ ...form, paymentStatus: event.target.value })
                  }
                >
                  <option value="UNPAID">Belum bayar</option>
                  <option value="PAID">Lunas</option>
                  <option value="WAIVED">Dibebaskan</option>
                </select>
              </Field>
              <Field label="Catatan">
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
                  {mutation.pending ? "Menambahkan…" : "Tambah pendaftaran"}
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
          <CardTitle>Daftar pendaftaran</CardTitle>
          <CardDescription>
            {data.registrations.length} pendaftaran · data pemain disimpan
            sesuai saat didaftarkan
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.registrations.some(
            (registration) => registration.importedFrom === "TMS",
          ) && (
            <p className="mb-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
              Pendaftaran bertanda <strong>TMS</strong> sudah diverifikasi di
              aplikasi TMS dan langsung menjadi tim. Pergantian pasangan dan
              pengunduran diri ikut masuk saat &ldquo;Perbarui dari TMS&rdquo; di
              halaman turnamen. Batalkan pendaftarannya di TMS — jika hanya
              dibatalkan di sini, pendaftaran akan masuk lagi saat diperbarui
              selama TMS masih mengonfirmasinya.
            </p>
          )}
          {data.registrations.length === 0 ? (
            <EmptyState title="Belum ada pendaftaran" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Pemain</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Pembayaran</TableHead>
                  <TableHead>Aksi</TableHead>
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
                      <Badge variant="outline">
                        {registrationStatusLabel[registration.status]}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {registration.importedFrom === "TMS"
                        ? "Diurus di TMS"
                        : paymentStatusLabel[registration.paymentStatus]}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-2">
                        {["PENDING", "WAITLISTED"].includes(
                          registration.status,
                        ) && (
                          <ConfirmAction
                            label="Konfirmasi"
                            title="Konfirmasi pendaftaran?"
                            description="Pendaftaran ini akan menjadi tim, dan data anggotanya untuk turnamen ini dikunci."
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
                            Perbarui data pemain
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
                            Daftar tunggu
                          </Button>
                        )}
                        {!["REJECTED", "CANCELLED", "CONFIRMED"].includes(
                          registration.status,
                        ) && (
                          <ReasonAction
                            label="Tolak"
                            title="Tolak pendaftaran?"
                            description="Alasannya dicatat di pendaftaran."
                            variant="destructive"
                            pending={mutation.pending}
                            onConfirm={(reason) => reject(registration, reason)}
                          />
                        )}
                        {!["REJECTED", "CANCELLED"].includes(
                          registration.status,
                        ) && (
                          <ConfirmAction
                            label="Batalkan"
                            title="Batalkan pendaftaran?"
                            description="Tim yang sudah terkonfirmasi hanya bisa dibatalkan sebelum bertanding."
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

/**
 * TEAM categories register squads instead of pairs (Phase 12.3): there is no
 * pending/confirm step — creating the squad *is* the registration — and the roster
 * size is whatever the category configured, not a fixed 1-or-2 slots.
 */
function TeamRosterWorkspace({
  api,
  category,
  teams,
  communityId,
  communityName,
  onChanged,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  teams: AdminTeam[];
  communityId: string;
  communityName: string;
  onChanged: () => Promise<unknown>;
}) {
  const mutation = useAdminMutation();
  const rosterSize = category.rosterSize ?? 0;
  const [displayName, setDisplayName] = useState("");
  const [clubName, setClubName] = useState("");
  const [players, setPlayers] = useState<Array<PlayerDirectorySummary | null>>(
    Array.from({ length: rosterSize }, () => null),
  );

  async function register(event: React.FormEvent) {
    event.preventDefault();
    const playerIds = players.flatMap((player) => (player ? [player.id] : []));
    const parsed = createTeamRosterRequestSchema.safeParse({
      displayName,
      clubName: clubName || undefined,
      playerIds,
    });
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.message ?? "Isi nama skuad dan semua pemain",
            ),
          ),
        "",
      );
      return;
    }
    const created = await mutation.run(
      () => adminApi.teams.createRoster(api, category.id, parsed.data),
      "Skuad terdaftar.",
    );
    if (created) {
      setDisplayName("");
      setClubName("");
      setPlayers(Array.from({ length: rosterSize }, () => null));
      await onChanged();
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Daftarkan skuad</CardTitle>
          <CardDescription>
            Kategori ini beregu — tiap tim butuh tepat {rosterSize} pemain dari
            direktori pemain. Mendaftarkan skuad langsung membuat tim.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={register}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nama skuad">
                <Input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </Field>
              <Field label="Klub" hint="Opsional">
                <Input
                  value={clubName}
                  onChange={(event) => setClubName(event.target.value)}
                />
              </Field>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              {players.map((player, index) => (
                <PlayerPicker
                  key={index}
                  api={api}
                  communityId={communityId}
                  communityName={communityName}
                  label={`Pemain ${index + 1}`}
                  value={player}
                  onChange={(next) =>
                    setPlayers(
                      players.map((entry, position) =>
                        position === index ? next : entry,
                      ),
                    )
                  }
                  excludeIds={players
                    .filter((_, position) => position !== index)
                    .flatMap((entry) => (entry ? [entry.id] : []))}
                />
              ))}
            </div>
            <Button disabled={mutation.pending} type="submit">
              {mutation.pending ? "Mendaftarkan…" : "Daftarkan skuad"}
            </Button>
          </form>
          <div className="mt-4">
            <Feedback error={mutation.error} success={mutation.success} />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Skuad terdaftar</CardTitle>
          <CardDescription>
            {teams.length} skuad · undian dan bagan masih ditolak sampai fitur
            beregu lengkap tersedia.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {teams.length === 0 ? (
            <EmptyState
              title="Belum ada skuad"
              description="Daftarkan skuad pertama di atas."
            />
          ) : (
            <div className="space-y-3">
              {teams.map((team) => (
                <SquadRow
                  key={team.id}
                  api={api}
                  team={team}
                  rosterSize={rosterSize}
                  communityId={communityId}
                  communityName={communityName}
                  pending={mutation.pending}
                  onChanged={onChanged}
                  run={mutation.run}
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function SquadRow({
  api,
  team,
  rosterSize,
  communityId,
  communityName,
  pending,
  onChanged,
  run,
}: {
  api: ApiClient;
  team: AdminTeam;
  rosterSize: number;
  communityId: string;
  communityName: string;
  pending: boolean;
  onChanged: () => Promise<unknown>;
  run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [players, setPlayers] = useState<Array<PlayerDirectorySummary | null>>(
    () => {
      const roster = team.roster ?? [];
      return Array.from({ length: rosterSize }, (_, index) => {
        const entry = roster.find((member) => member.position === index + 1);
        return entry
          ? {
              id: entry.player.id,
              fullName: entry.player.fullName,
              displayName: entry.player.displayName,
              gradeLabel: entry.player.gradeLabel,
              gradeScheme: entry.player.gradeScheme,
              club: entry.player.club ? { id: null, name: entry.player.club } : null,
              city: entry.player.city,
              country: entry.player.country,
              isManagedByActingCommunity: false,
            }
          : null;
      });
    },
  );

  async function replace() {
    const playerIds = players.flatMap((player) => (player ? [player.id] : []));
    const parsed = replaceTeamRosterRequestSchema.safeParse({ playerIds });
    if (!parsed.success) return;
    const result = await run(
      () => adminApi.teams.replaceRoster(api, team.id, parsed.data),
      "Skuad diperbarui.",
    );
    if (result) {
      setEditing(false);
      await onChanged();
    }
  }

  async function remove(reason: string, disqualify: boolean) {
    const result = await run(
      () => adminApi.teams.withdraw(api, team.id, reason, disqualify),
      disqualify ? "Tim didiskualifikasi." : "Tim diundurkan.",
    );
    if (result) await onChanged();
  }

  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-col justify-between gap-3 sm:flex-row">
        <div>
          <div className="flex items-center gap-2">
            <p className="font-semibold">{team.displayName}</p>
            <Badge variant={team.status === "ACTIVE" ? "default" : "destructive"}>
              {teamStatusLabel[team.status]}
            </Badge>
            {team.clubName && <Badge variant="outline">{team.clubName}</Badge>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {(team.roster ?? [])
              .map(
                (member) =>
                  `${member.position}. ${member.player.displayName || member.player.fullName}`,
              )
              .join(" · ")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing(!editing)}>
            Ubah skuad
          </Button>
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Undurkan"
              title="Undurkan tim?"
              description="Server akan menentukan pertandingan yang menjadi walkover."
              pending={pending}
              onConfirm={(reason) => remove(reason, false)}
            />
          )}
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Diskualifikasi"
              title="Diskualifikasi tim?"
              description="Tindakan ini dicatat di log dan bisa memengaruhi jadwal pertandingan."
              variant="destructive"
              pending={pending}
              onConfirm={(reason) => remove(reason, true)}
            />
          )}
        </div>
      </div>
      {editing && (
        <div className="mt-4 space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            {players.map((player, index) => (
              <PlayerPicker
                key={index}
                api={api}
                communityId={communityId}
                communityName={communityName}
                label={`Pemain ${index + 1}`}
                value={player}
                onChange={(next) =>
                  setPlayers(
                    players.map((entry, position) =>
                      position === index ? next : entry,
                    ),
                  )
                }
                excludeIds={players
                  .filter((_, position) => position !== index)
                  .flatMap((entry) => (entry ? [entry.id] : []))}
              />
            ))}
          </div>
          <Button disabled={pending} onClick={() => void replace()}>
            Simpan skuad
          </Button>
        </div>
      )}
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
        <CardTitle>Tim dan pasangan</CardTitle>
        <CardDescription>
          Anggota berasal dari pendaftaran yang terkonfirmasi; nama tim,
          unggulan, dan klub tetap bisa diubah.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {teams.length === 0 ? (
          <EmptyState
            title="Belum ada tim terkonfirmasi"
            description="Konfirmasi pendaftaran agar menjadi tim."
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
      "Tim diperbarui.",
    );
    if (result) {
      setEditing(false);
      await onChanged();
    }
  }
  async function remove(reason: string, disqualify: boolean) {
    const result = await run(
      () => adminApi.teams.withdraw(api, team.id, reason, disqualify),
      disqualify ? "Tim didiskualifikasi." : "Tim diundurkan.",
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
              {teamStatusLabel[team.status]}
            </Badge>
            {team.seed && <Badge variant="outline">Unggulan {team.seed}</Badge>}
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
            Ubah
          </Button>
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Undurkan"
              title="Undurkan tim?"
              description="Server akan menentukan pertandingan yang menjadi walkover."
              pending={pending}
              onConfirm={(reason) => remove(reason, false)}
            />
          )}
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Diskualifikasi"
              title="Diskualifikasi tim?"
              description="Tindakan ini dicatat di log dan bisa memengaruhi jadwal pertandingan."
              variant="destructive"
              pending={pending}
              onConfirm={(reason) => remove(reason, true)}
            />
          )}
        </div>
      </div>
      {editing && (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Field label="Nama tampilan">
            <Input
              value={form.displayName}
              onChange={(event) =>
                setForm({ ...form, displayName: event.target.value })
              }
            />
          </Field>
          <Field label="Unggulan">
            <Input
              min="1"
              type="number"
              value={form.seed}
              onChange={(event) =>
                setForm({ ...form, seed: event.target.value })
              }
            />
          </Field>
          <Field label="Klub">
            <Input
              value={form.clubName}
              onChange={(event) =>
                setForm({ ...form, clubName: event.target.value })
              }
            />
          </Field>
          <Button disabled={pending} onClick={() => void save()}>
            Simpan tim
          </Button>
        </div>
      )}
    </div>
  );
}
