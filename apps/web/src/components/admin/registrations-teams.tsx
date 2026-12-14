"use client";

import {
  createRegistrationRequestSchema,
  createTeamRosterRequestSchema,
  replaceTeamPlayersRequestSchema,
  replaceTeamRosterRequestSchema,
  updateTeamRequestSchema,
  type AdminCategoryDetail,
  type AdminTeam,
  type PlayerDirectorySummary,
  type Registration,
  type RegistrationPlayerSnapshot,
} from "@tournament/contracts";
import { useState } from "react";
import { ArrowLeftRight, ClipboardList, Pencil, Plus, ShieldCheck, Users } from "lucide-react";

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
  // A player takes one place per category; rejected or cancelled ones free it again.
  const registeredIds = data.registrations
    .filter((registration) => registration.status === "PENDING" || registration.status === "CONFIRMED" || registration.status === "WAITLISTED")
    .flatMap((registration) => registration.players.map((player) => player.playerId));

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
      <Card className="min-w-0 rounded-3xl shadow-sm">
        <CardHeader className="rounded-t-3xl border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
          <CardTitle className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-brand-100 text-brand-700"><Plus aria-hidden="true" className="size-5" /></span>
            Tambah pendaftaran
          </CardTitle>
          <CardDescription className="max-w-2xl leading-relaxed">
            Pilih {category.discipline === "DOUBLES" ? "dua pemain untuk satu pasangan" : "satu pemain"} dari direktori, lalu isi pembayaran.
            Pemain dari komunitas mana pun bisa didaftarkan.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 sm:p-6">
          <form className="space-y-5" onSubmit={addRegistration}>
            <div className="grid gap-4 lg:grid-cols-2">
              <PlayerPicker
                api={api}
                communityId={data.communityId}
                communityName={communityName}
                label="Pemain 1"
                value={playerOne}
                onChange={setPlayerOne}
                excludeIds={playerTwo ? [playerTwo.id] : []}
                registeredIds={registeredIds}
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
                  registeredIds={registeredIds}
                />
              )}
            </div>
            <div className="grid gap-4 rounded-2xl border border-slate-100 bg-slate-50/70 p-4 md:grid-cols-[200px_1fr]">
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
              <Field label="Catatan" hint="Opsional, misalnya keterangan pembayaran atau kebutuhan peserta.">
                <Textarea
                  className="min-h-20"
                  value={form.notes}
                  onChange={(event) =>
                    setForm({ ...form, notes: event.target.value })
                  }
                />
              </Field>
            </div>
              <div className="flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="max-w-lg text-xs leading-relaxed text-slate-500">Setelah ditambahkan, konfirmasi pendaftaran di daftar bawah agar peserta menjadi tim.</p>
                <Button
                  className="w-full shrink-0 gap-2 sm:w-auto"
                  disabled={mutation.pending}
                  type="submit"
                >
                  <Plus aria-hidden="true" className="size-4" />
                  {mutation.pending ? "Menambahkan…" : "Tambah pendaftaran"}
                </Button>
              </div>
          </form>
          <div className="mt-4">
            <Feedback error={mutation.error} success={mutation.success} />
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
        <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-slate-50 to-white p-5 sm:p-6">
          <CardTitle className="flex flex-wrap items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-700"><ClipboardList aria-hidden="true" className="size-5" /></span>
            Daftar pendaftaran
            <Badge variant="secondary">{data.registrations.length} pendaftaran</Badge>
          </CardTitle>
          <CardDescription className="leading-relaxed">
            Periksa peserta dan pembayaran, lalu konfirmasi pendaftaran yang siap menjadi tim.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 sm:p-6">
          {data.registrations.some(
            (registration) => registration.importedFrom === "TMS",
          ) && (
            <p className="mb-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
              Pendaftaran bertanda <strong>TMS</strong> sudah diverifikasi di
              aplikasi TMS dan langsung menjadi tim. Pergantian pasangan dan
              pengunduran diri ikut masuk saat &ldquo;Perbarui dari TMS&rdquo;
              di halaman turnamen. Batalkan pendaftarannya di TMS — jika hanya
              dibatalkan di sini, pendaftaran akan masuk lagi saat diperbarui
              selama TMS masih mengonfirmasinya.
            </p>
          )}
          {data.registrations.length === 0 ? (
            <EmptyState title="Belum ada pendaftaran" />
          ) : (
            <Table className="min-w-[760px]">
              <TableHeader className="bg-slate-50 text-xs uppercase tracking-wide">
                <TableRow>
                  <TableHead>Pemain</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Pembayaran</TableHead>
                  <TableHead className="w-[300px]">Aksi pendaftaran</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.registrations.map((registration) => (
                  <TableRow key={registration.id}>
                    <TableCell className="min-w-60 align-top">
                      <div className="space-y-2">
                        {registration.players.map((player, index) => (
                          <p key={index} className="flex items-start gap-2 font-medium leading-relaxed text-slate-800">
                            <span aria-hidden="true" className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-100 text-[10px] text-slate-500">{index + 1}</span>
                            {snapshotText(player)}
                          </p>
                        ))}
                      </div>
                      {registration.importedFrom === "TMS" && (
                        <Badge className="mt-2" variant="secondary">
                          TMS
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={registration.status === "CONFIRMED" ? "default" : ["REJECTED", "CANCELLED"].includes(registration.status) ? "destructive" : "secondary"}>
                        {registrationStatusLabel[registration.status]}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant={registration.paymentStatus === "PAID" && registration.importedFrom !== "TMS" ? "default" : "outline"}>{registration.importedFrom === "TMS"
                        ? "Diurus di TMS"
                        : paymentStatusLabel[registration.paymentStatus]}</Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-2">
                        {["REJECTED", "CANCELLED"].includes(registration.status) && <span className="text-xs text-slate-400">Tidak ada tindakan</span>}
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
        communityId={data.communityId}
        communityName={communityName}
        hasGroupStage={category.configuration.groupStage.enabled}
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
  const min = category.rosterSize ?? 1;
  const max = category.rosterMaxSize ?? null;
  // Men's, women's and mixed partai can only be filled with players whose gender is known.
  const needsGender = [
    ...(category.tieRubbers ?? []),
    ...(category.relaySegments ?? []),
  ].some((rubber) => rubber.gender);
  const [displayName, setDisplayName] = useState("");
  const [clubName, setClubName] = useState("");
  const [players, setPlayers] = useState<Array<PlayerDirectorySummary | null>>(
    () => Array.from({ length: min }, () => null),
  );

  async function register(event: React.FormEvent) {
    event.preventDefault();
    const playerIds = players.flatMap((player) => (player ? [player.id] : []));
    const parsed = createTeamRosterRequestSchema.safeParse({
      displayName,
      clubName: clubName || undefined,
      playerIds,
    });
    if (!parsed.success || playerIds.length < min) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              playerIds.length < min
                ? `Skuad butuh minimal ${min} pemain`
                : (parsed.error?.issues[0]?.message ?? "Isi nama skuad dan pemainnya"),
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
      setPlayers(Array.from({ length: min }, () => null));
      await onChanged();
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Daftarkan skuad</CardTitle>
          <CardDescription>
            Kategori ini beregu — tiap tim berisi {squadRule(min, max)} pemain dari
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
            <RosterSlots
              api={api}
              communityId={communityId}
              communityName={communityName}
              players={players}
              onChange={setPlayers}
              min={min}
              max={max}
            />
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
            {teams.length} skuad. Susunan pemain per partai diisi di halaman
            pertandingan setelah undian.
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
                  min={min}
                  max={max}
                  needsGender={needsGender}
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

const squadRule = (min: number, max: number | null) =>
  max === min ? `tepat ${min}` : max === null ? `minimal ${min}` : `${min} sampai ${max}`;

/** The player pickers of one squad: at least `min` places, and more up to `max`. */
function RosterSlots({
  api,
  communityId,
  communityName,
  players,
  onChange,
  min,
  max,
}: {
  api: ApiClient;
  communityId: string;
  communityName: string;
  players: Array<PlayerDirectorySummary | null>;
  onChange: (players: Array<PlayerDirectorySummary | null>) => void;
  min: number;
  max: number | null;
}) {
  return (
    <div className="space-y-3">
      <div className="grid gap-4 lg:grid-cols-2">
        {players.map((player, index) => (
          <div key={index} className="space-y-1">
            <PlayerPicker
              api={api}
              communityId={communityId}
              communityName={communityName}
              label={`Pemain ${index + 1}`}
              value={player}
              onChange={(next) =>
                onChange(
                  players.map((entry, position) =>
                    position === index ? next : entry,
                  ),
                )
              }
              excludeIds={players
                .filter((_, position) => position !== index)
                .flatMap((entry) => (entry ? [entry.id] : []))}
            />
            {players.length > min && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  onChange(players.filter((_, position) => position !== index))
                }
              >
                Hapus pemain {index + 1}
              </Button>
            )}
          </div>
        ))}
      </div>
      {(max === null || players.length < max) && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onChange([...players, null])}
        >
          <Plus aria-hidden="true" className="size-4" />
          Tambah pemain
        </Button>
      )}
    </div>
  );
}

function SquadRow({
  api,
  team,
  min,
  max,
  needsGender,
  communityId,
  communityName,
  pending,
  onChanged,
  run,
}: {
  api: ApiClient;
  team: AdminTeam;
  min: number;
  max: number | null;
  needsGender: boolean;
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
      return Array.from({ length: Math.max(min, roster.length) }, (_, index) => {
        const entry = roster.find((member) => member.position === index + 1);
        return entry
          ? {
              id: entry.player.id,
              fullName: entry.player.fullName,
              displayName: entry.player.displayName,
              gradeLabel: entry.player.gradeLabel,
              gradeScheme: entry.player.gradeScheme,
              club: entry.player.club
                ? { id: null, name: entry.player.club }
                : null,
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

  async function saveGender(playerId: string, gender: "MALE" | "FEMALE") {
    const saved = await run(
      () => adminApi.players.saveProfile(api, communityId, playerId, { gender }),
      "Jenis kelamin disimpan.",
    );
    if (saved) await onChanged();
  }
  const roster = team.roster ?? [];
  const men = roster.filter((member) => member.gender === "MALE").length;
  const women = roster.filter((member) => member.gender === "FEMALE").length;
  const unknown = roster.filter((member) => !member.gender);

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
            {team.clubName && <Badge variant="outline">{team.clubName}</Badge>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {(team.roster ?? [])
              .map(
                (member) =>
                  `${member.position}. ${member.player.displayName || member.player.fullName}${
                    needsGender && member.gender === "MALE"
                      ? " (putra)"
                      : needsGender && member.gender === "FEMALE"
                        ? " (putri)"
                        : ""
                  }`,
              )
              .join(" · ")}
          </p>
          {needsGender && (
            <p className="mt-1 text-xs font-medium text-slate-600">
              {men} putra · {women} putri
              {unknown.length > 0 ? ` · ${unknown.length} belum diisi jenis kelaminnya` : ""}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditing(!editing)}
          >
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
      {needsGender && unknown.length > 0 && (
        <div className="mt-3 grid gap-2 rounded-lg bg-amber-50 p-3 sm:grid-cols-2">
          {unknown.map((member) => (
            <Field
              key={member.player.id}
              label={`Jenis kelamin ${member.player.displayName || member.player.fullName}`}
            >
              <select
                className={selectClassName}
                disabled={pending}
                value=""
                onChange={(event) => {
                  const gender = event.target.value;
                  if (gender === "MALE" || gender === "FEMALE")
                    void saveGender(member.player.id, gender);
                }}
              >
                <option value="">Pilih…</option>
                <option value="MALE">Laki-laki</option>
                <option value="FEMALE">Perempuan</option>
              </select>
            </Field>
          ))}
        </div>
      )}
      {editing && (
        <div className="mt-4 space-y-4">
          <RosterSlots
            api={api}
            communityId={communityId}
            communityName={communityName}
            players={players}
            onChange={setPlayers}
            min={min}
            max={max}
          />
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
  communityId,
  communityName,
  hasGroupStage,
  pending,
  onChanged,
  run,
}: {
  api: ApiClient;
  teams: AdminTeam[];
  communityId: string;
  communityName: string;
  hasGroupStage: boolean;
  pending: boolean;
  onChanged: () => Promise<unknown>;
  run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null>;
}) {
  return (
    <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
      <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
        <CardTitle className="flex flex-wrap items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-brand-100 text-brand-700"><ShieldCheck aria-hidden="true" className="size-5" /></span>
          Tim dan pasangan
          <Badge variant="outline">{teams.length} tim</Badge>
        </CardTitle>
        <CardDescription className="max-w-2xl leading-relaxed">
          Anggota berasal dari pendaftaran yang terkonfirmasi; nama tim,
          unggulan, dan klub tetap bisa diubah.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-4 sm:p-6">
        {teams.length === 0 ? (
          <EmptyState
            title="Belum ada tim terkonfirmasi"
            description="Konfirmasi pendaftaran agar menjadi tim."
          />
        ) : (
          <div className="space-y-4">
            {teams.map((team) => (
              <TeamRow
                key={team.id}
                api={api}
                team={team}
                communityId={communityId}
                communityName={communityName}
                hasGroupStage={hasGroupStage}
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

/** The BWF group-stage rule: a leaver's group results are removed, not just forfeited. */
const VOID_GROUP_RESULTS_OPTION = {
  label: "Hapus semua hasil pertandingan grup tim ini (aturan BWF)",
  hint: "Pertandingan fase grup tim ini dibatalkan, yang sudah dimainkan maupun belum, dan tidak dihitung di klasemen — lawan tidak mendapat kemenangan dari tim yang mundur. Pertandingan babak gugur tetap menjadi walkover. Tidak bisa dipakai setelah fase grup selesai.",
};

function TeamRow({
  api,
  team,
  communityId,
  communityName,
  hasGroupStage,
  pending,
  onChanged,
  run,
}: {
  api: ApiClient;
  team: AdminTeam;
  communityId: string;
  communityName: string;
  hasGroupStage: boolean;
  pending: boolean;
  onChanged: () => Promise<unknown>;
  run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [swapping, setSwapping] = useState(false);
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
  async function remove(reason: string, disqualify: boolean, voidGroupResults: boolean) {
    const result = await run(
      () => adminApi.teams.withdraw(api, team.id, reason, disqualify, voidGroupResults ? "VOID" : "KEEP"),
      disqualify ? "Tim didiskualifikasi." : "Tim diundurkan.",
    );
    if (result) await onChanged();
  }
  // Only a category with a group stage has group results to remove.
  const voidOption = hasGroupStage ? VOID_GROUP_RESULTS_OPTION : undefined;
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm motion-safe:transition-shadow hover:shadow-md">
      <div className="flex flex-col justify-between gap-4 p-4 lg:flex-row lg:items-start sm:p-5">
        <div className="flex min-w-0 gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Users aria-hidden="true" className="size-5" /></span>
          <div className="min-w-0 space-y-2">
            <p className="break-words font-semibold text-slate-900">{team.displayName}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={team.status === "ACTIVE" ? "default" : "destructive"}
            >
              {teamStatusLabel[team.status]}
            </Badge>
            {team.seed && <Badge variant="outline">Unggulan {team.seed}</Badge>}
            {team.clubName && <Badge variant="secondary">{team.clubName}</Badge>}
          </div>
          <ul className="space-y-1 text-sm text-slate-600" aria-label="Anggota tim">
            {team.members.map((member) => (
              <li key={member.position} className="flex items-start gap-2">
                <span className="text-xs leading-5 text-slate-400">{member.position}.</span>
                <span className="break-words">{member.player.displayName || member.player.fullName}</span>
              </li>
            ))}
          </ul>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 border-t border-slate-100 pt-3 lg:max-w-xs lg:justify-end lg:border-0 lg:pt-0">
          <Button
            size="sm"
            variant="outline"
            className="gap-2"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            <Pencil aria-hidden="true" className="size-3.5" />
            Ubah
          </Button>
          {team.status === "ACTIVE" && (
            <Button
              size="sm"
              variant="outline"
              className="gap-2"
              aria-expanded={swapping}
              onClick={() => setSwapping(!swapping)}
            >
              <ArrowLeftRight aria-hidden="true" className="size-3.5" />
              Ganti pemain
            </Button>
          )}
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Undurkan"
              title="Undurkan tim?"
              description="Pertandingan yang belum dimainkan menjadi walkover untuk lawannya. Hasil yang sudah dimainkan tetap berlaku, kecuali Anda menghapusnya di bawah."
              pending={pending}
              option={voidOption}
              onConfirm={(reason, voidGroupResults) => remove(reason, false, voidGroupResults)}
            />
          )}
          {team.status === "ACTIVE" && (
            <ReasonAction
              label="Diskualifikasi"
              title="Diskualifikasi tim?"
              description="Tindakan ini dicatat di log dan bisa memengaruhi jadwal pertandingan."
              variant="destructive"
              pending={pending}
              option={voidOption}
              onConfirm={(reason, voidGroupResults) => remove(reason, true, voidGroupResults)}
            />
          )}
        </div>
      </div>
      {editing && (
        <div className="grid gap-4 border-t border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-[2fr_1fr_2fr]">
          <Field label="Nama tampilan">
            <Input
              value={form.displayName}
              onChange={(event) =>
                setForm({ ...form, displayName: event.target.value })
              }
            />
          </Field>
          <Field label="Unggulan" hint="Kosongkan jika bukan unggulan.">
            <Input
              min="1"
              type="number"
              value={form.seed}
              onChange={(event) =>
                setForm({ ...form, seed: event.target.value })
              }
            />
          </Field>
          <Field label="Klub" hint="Opsional">
            <Input
              value={form.clubName}
              onChange={(event) =>
                setForm({ ...form, clubName: event.target.value })
              }
            />
          </Field>
          <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:justify-end lg:col-span-3">
          <Button variant="outline" disabled={pending} onClick={() => setEditing(false)}>Tutup</Button>
          <Button disabled={pending} onClick={() => void save()}>
            Simpan tim
          </Button>
          </div>
        </div>
      )}
      {swapping && (
        <ReplacePlayersPanel
          api={api}
          team={team}
          communityId={communityId}
          communityName={communityName}
          pending={pending}
          onClose={() => setSwapping(false)}
          onChanged={onChanged}
          run={run}
        />
      )}
    </div>
  );
}

/** A team member as the player picker shows a chosen player. */
function memberAsPick(player: AdminTeam["members"][number]["player"]): PlayerDirectorySummary {
  return {
    id: player.id,
    fullName: player.fullName,
    displayName: player.displayName,
    gradeLabel: player.gradeLabel,
    gradeScheme: player.gradeScheme,
    club: player.club ? { id: null, name: player.club } : null,
    city: player.city,
    country: player.country,
    isManagedByActingCommunity: false,
  };
}

/**
 * "Ganti pemain": other players for this pair, in the same team. Its matches, results
 * and place in the standings stay; every match (also those already played) shows the
 * new names from now on. The reason goes to the log.
 */
function ReplacePlayersPanel({
  api,
  team,
  communityId,
  communityName,
  pending,
  onClose,
  onChanged,
  run,
}: {
  api: ApiClient;
  team: AdminTeam;
  communityId: string;
  communityName: string;
  pending: boolean;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
  run: <T>(operation: () => Promise<T>, message: string) => Promise<T | null>;
}) {
  const ordered = [...team.members].sort((a, b) => a.position - b.position);
  const [players, setPlayers] = useState<Array<PlayerDirectorySummary | null>>(() => ordered.map((member) => memberAsPick(member.player)));
  const [reason, setReason] = useState("");
  const chosen = players.flatMap((player) => (player ? [player.id] : []));
  const unchanged = chosen.length === ordered.length && ordered.every((member, index) => member.player.id === chosen[index]);
  const parsed = replaceTeamPlayersRequestSchema.safeParse({ playerIds: chosen, reason });
  const ready = parsed.success && chosen.length === ordered.length && !unchanged;

  async function save() {
    if (!parsed.success) return;
    const result = await run(() => adminApi.teams.replacePlayers(api, team.id, parsed.data), "Pemain diganti. Tim, jadwal, dan hasilnya tetap.");
    if (result) {
      onClose();
      await onChanged();
    }
  }

  return (
    <section aria-label={`Ganti pemain ${team.displayName}`} className="space-y-4 border-t border-slate-200 bg-amber-50/40 p-4 sm:p-5">
      <div className="space-y-1">
        <p className="font-semibold text-slate-900">Ganti pemain</p>
        <p className="text-sm leading-relaxed text-slate-600">
          Pilih pemain pengganti. Tim tetap sama: jadwal, hasil pertandingan, dan posisinya di klasemen tidak berubah.
          Semua pertandingan tim ini, termasuk yang sudah selesai, akan menampilkan nama pemain baru.
        </p>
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
            onChange={(next) => setPlayers(players.map((entry, position) => (position === index ? next : entry)))}
            excludeIds={players.filter((_, position) => position !== index).flatMap((entry) => (entry ? [entry.id] : []))}
          />
        ))}
      </div>
      <Field label="Alasan" hint="Wajib, dicatat di log. Contoh: partner cedera, diganti panitia.">
        <Textarea aria-label="Alasan ganti pemain" value={reason} onChange={(event) => setReason(event.target.value)} />
      </Field>
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" disabled={pending} onClick={onClose}>Batal</Button>
        <Button disabled={pending || !ready} onClick={() => void save()}>
          Simpan pemain
        </Button>
      </div>
    </section>
  );
}
