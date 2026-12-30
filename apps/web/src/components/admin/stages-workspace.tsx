"use client";

import {
  type AdminCategoryDetail,
  type AdminStage,
  type AdminTeam,
  type ExecuteDrawRequest,
  type Group,
  type MatchSummary,
  type QualificationResult,
  type Qualifier,
} from "@tournament/contracts";
import { Check, GitBranch, GripVertical, LayoutGrid, Shuffle, Trophy, Wand2, X } from "lucide-react";
import Link from "next/link";
import { useState, type DragEvent, type ReactNode } from "react";

import { ConfirmAction, ReasonAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { FixtureOrderEditor } from "@/components/admin/fixture-order-editor";
import { selectClassName } from "@/components/admin/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import { ApiClientError, type ApiClient } from "@/lib/api/client";
import {
  label as enumLabel,
  matchStatusLabel,
  stageStatusLabel,
} from "@/lib/labels";
import { isTie, scoreOf } from "@/lib/team-tie";
import { cn } from "@/lib/utils";

interface StageData {
  stages: AdminStage[];
  teams: AdminTeam[];
}

const STATUS_HELP: Record<AdminStage["status"], string> = {
  PENDING:
    "Belum dimulai — atur tim di bawah, lalu aktifkan untuk membuat pertandingan.",
  ACTIVE: "Berjalan — pertandingan sedang dimainkan.",
  COMPLETED: "Selesai — semua pertandingan tuntas dan hasilnya final.",
};

const GROUP_STATUS_LABEL = {
  PENDING: "Belum dimulai",
  IN_PROGRESS: "Berjalan",
  COMPLETED: "Selesai",
} as const;

/** "Grup A", "Grup B", … — the same letters the server gives drawn groups. */
function groupLabel(index: number): string {
  let value = index;
  let name = "";
  do {
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return `Grup ${name}`;
}

function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_000_000);
}

export function StagesWorkspace({
  api,
  category,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
}) {
  const resource = useAdminResource(async (): Promise<StageData> => {
    const [stages, teams] = await Promise.all([
      adminApi.stages.list(api, category.id),
      adminApi.teams.list(api, category.id),
    ]);
    return { stages: stages.data, teams: teams.data };
  }, [api, category.id]);
  useRealtimeInvalidation({ scope: "CATEGORY", id: category.id }, () => {
    void resource.reload();
  });
  const mutation = useAdminMutation();
  if (!resource.data)
    return resource.error ? (
      <ErrorState description={errorMessage(resource.error)} />
    ) : (
      <LoadingState label="Memuat babak kompetisi…" />
    );
  const { stages, teams } = resource.data;
  const groupStage = stages.find((stage) => stage.type === "GROUP") ?? null;

  async function createPlan() {
    const result = await mutation.run(
      () => adminApi.stages.createPlan(api, category.id),
      "Rencana babak dibuat.",
    );
    if (result) resource.setData({ ...resource.data!, stages: result.data });
  }

  return (
    <div className="min-w-0 space-y-6">
      <div className="rounded-3xl border border-slate-200 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><GitBranch aria-hidden="true" className="size-5 text-brand-700" />Babak & undian</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">Atur susunan tim, periksa hasil undian, lalu aktifkan babak untuk membuat pertandingan.</p>
          </div>
          <Badge variant="outline" className="bg-white">{teams.filter((team) => team.status === "ACTIVE").length} tim aktif</Badge>
        </div>
        {stages.length > 0 && (
          <ol aria-label="Alur babak" className="mt-5 grid gap-3 sm:grid-cols-2">
            {[...stages].sort((a, b) => a.sequence - b.sequence).map((stage) => (
              <li key={stage.id} className={cn("flex items-center gap-3 rounded-2xl border p-3", stage.status === "ACTIVE" ? "border-brand-200 bg-brand-50" : "border-slate-200 bg-white")}>
                <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold", stage.status === "COMPLETED" ? "bg-brand-100 text-brand-800" : "bg-slate-100 text-slate-600")}>
                  {stage.status === "COMPLETED" ? <Check aria-label="Selesai" className="size-4" /> : stage.sequence}
                </span>
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-slate-900">{stage.name}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{stageStatusLabel[stage.status]}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
      <Feedback error={mutation.error} />
      {stages.length === 0 && !category.formatChosen ? (
        <Card className="rounded-3xl border-amber-200 bg-amber-50/50">
          <CardHeader>
            <CardTitle>Pilih format dulu</CardTitle>
            <CardDescription>
              Kategori ini belum punya format pertandingan, jadi babak belum
              bisa dibuat. Pilih fase grup + sistem gugur, fase grup saja, atau
              sistem gugur saja di tab Format & aturan.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link href="?tab=configuration">Buka Format & aturan</Link>
            </Button>
          </CardContent>
        </Card>
      ) : stages.length === 0 ? (
        <Card className="rounded-3xl border-dashed bg-slate-50/50">
          <CardHeader>
            <CardTitle>Belum ada rencana babak</CardTitle>
            <CardDescription>
              Membuat babak sesuai format kategori ini: fase grup lalu sistem
              gugur, fase grup saja, atau sistem gugur saja. Pastikan tim sudah
              terkonfirmasi.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              disabled={mutation.pending}
              onClick={() => void createPlan()}
            >
              {mutation.pending ? "Membuat…" : "Buat rencana babak"}
            </Button>
          </CardContent>
        </Card>
      ) : (
        stages.map((stage) =>
          stage.type === "GROUP" ? (
            <GroupStagePanel
              key={stage.id}
              api={api}
              category={category}
              stage={stage}
              teams={teams}
              knockoutStarted={stages.some((other) => other.sequence > stage.sequence && other.status !== "PENDING")}
              onChanged={() => resource.reload()}
            />
          ) : (
            <KnockoutStagePanel
              key={stage.id}
              api={api}
              category={category}
              stage={stage}
              teams={teams}
              groupStageId={groupStage?.id ?? null}
              onChanged={() => resource.reload()}
            />
          ),
        )
      )}
    </div>
  );
}

function StageHeader({
  stage,
  description,
}: {
  stage: AdminStage;
  description: string;
}) {
  return (
    <CardHeader className="rounded-t-3xl border-b border-slate-100 bg-gradient-to-br from-slate-50 to-white p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <CardTitle className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
              {stage.type === "GROUP" ? <LayoutGrid aria-hidden="true" className="size-5" /> : <Trophy aria-hidden="true" className="size-5" />}
            </span>
            {stage.sequence}. {stage.name}
          </CardTitle>
          <CardDescription className="mt-3 max-w-2xl leading-relaxed">{description}</CardDescription>
        </div>
        <Badge variant={stage.status === "ACTIVE" ? "default" : "outline"}>
          {stageStatusLabel[stage.status]}
        </Badge>
      </div>
      <p className={cn("mt-3 rounded-xl border px-3 py-2.5 text-xs leading-relaxed", stage.status === "ACTIVE" ? "border-brand-200 bg-brand-50 text-brand-800" : "border-slate-200 bg-white text-slate-600")}>{STATUS_HELP[stage.status]}</p>
    </CardHeader>
  );
}

/** Throws a drawn stage away, e.g. a test run, so it can be drawn again. */
function ResetStage({ api, category, stage, onChanged }: { api: ApiClient; category: AdminCategoryDetail; stage: AdminStage; onChanged: () => Promise<unknown> }) {
  const mutation = useAdminMutation();
  const group = stage.type === "GROUP";
  const what = group ? "undian grup" : "bagan";
  return (
    <div className="space-y-3 rounded-2xl border border-red-200 bg-red-50/50 p-4">
      <p className="text-xs leading-relaxed text-slate-600">
        Salah undi atau hanya data tes? Reset {what}: semua pertandingan babak ini beserta skor, jadwal, dan lapangannya
        dihapus. Tim dan pendaftar tetap, dan bisa diedit sebelum diundi lagi.
      </p>
      <ReasonAction
        label={`Reset ${what}`}
        title={`Reset ${what} ${category.name}?`}
        description="Yang dihapus tidak bisa dikembalikan. Tutup dulu halaman skor di HP wasit. Alasannya dicatat di log."
        variant="destructive"
        confirmText={category.name}
        pending={mutation.pending}
        onConfirm={async (reason) => {
          const result = await mutation.run(() => adminApi.stages.reset(api, stage.id, reason), `${group ? "Undian grup" : "Bagan"} direset.`);
          if (result) await onChanged();
        }}
      />
      <Feedback error={mutation.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Group stage
// ---------------------------------------------------------------------------

function GroupStagePanel({
  api,
  category,
  stage,
  teams,
  knockoutStarted,
  onChanged,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  stage: AdminStage;
  teams: AdminTeam[];
  knockoutStarted: boolean;
  onChanged: () => Promise<unknown>;
}) {
  const mutation = useAdminMutation();
  const structure = useAdminResource(async (): Promise<{
    groups: Group[];
    matches: MatchSummary[];
  }> => {
    const [groups, matches] = await Promise.all([
      adminApi.stages.groups(api, stage.id),
      adminApi.matches.list(api, { stageId: stage.id }),
    ]);
    return { groups: groups.data, matches: matches.data };
  }, [api, stage.id, stage.status]);
  useRealtimeInvalidation({ scope: "CATEGORY", id: category.id }, () => {
    void structure.reload();
  });
  const teamNames = new Map(teams.map((team) => [team.id, team.displayName]));
  const hasKnockout = category.configuration.knockout.enabled;

  async function complete() {
    const result = await mutation.run(
      () => adminApi.stages.complete(api, stage.id),
      hasKnockout
        ? "Fase grup selesai — babak gugur sekarang bisa diaktifkan."
        : "Fase grup selesai — kategori selesai, juara dari klasemen grup.",
    );
    if (result) await onChanged();
  }

  return (
    <Card className="min-w-0 rounded-3xl shadow-sm">
      <StageHeader
        stage={stage}
        description="Setengah kompetisi: setiap tim melawan semua tim lain di grupnya."
      />
      <CardContent className="space-y-5 p-4 sm:p-6">
        {stage.status === "PENDING" ? (
          <GroupDrawBoard
            api={api}
            category={category}
            stage={stage}
            teams={teams.filter((team) => team.status === "ACTIVE")}
            onActivated={async () => {
              await structure.reload();
              await onChanged();
            }}
          />
        ) : structure.loading && !structure.data ? (
          <LoadingState label="Memuat grup dan jadwal…" />
        ) : structure.data && structure.data.groups.length > 0 ? (
          <>
            <GroupsView groups={structure.data.groups} teamNames={teamNames} />
            {stage.status === "ACTIVE" &&
            stage.configSnapshot?.groupStage.orderingMethod === "MANUAL" ? (
              <FixtureOrderEditor
                api={api}
                stageId={stage.id}
                matches={structure.data.matches}
                groups={structure.data.groups}
                teamNames={teamNames}
                onSaved={() => structure.reload()}
              />
            ) : null}
            <FixturesView
              matches={structure.data.matches}
              teamNames={teamNames}
            />
            {stage.status === "ACTIVE" && (
              <ConfirmAction
                label="Selesaikan fase grup"
                title="Selesaikan fase grup?"
                description={
                  hasKnockout
                    ? "Semua pertandingan grup harus selesai (atau walkover). Klasemen menjadi final dan menentukan siapa yang lolos."
                    : "Semua pertandingan grup harus selesai (atau walkover). Klasemen menjadi final dan kategori ini selesai."
                }
                pending={mutation.pending}
                onConfirm={complete}
              />
            )}
          </>
        ) : (
          <EmptyState title="Belum ada grup" />
        )}
        <Feedback error={mutation.error} />
        {stage.status === "PENDING" ? null : knockoutStarted ? (
          <p className="text-xs text-slate-500">Untuk mengulang undian grup, reset dulu babak gugur di bawah.</p>
        ) : (
          <ResetStage api={api} category={category} stage={stage} onChanged={onChanged} />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Teams are placed into groups by hand: drag a team card onto a group (or use its
 * "Move to" menu). "Random draw" asks the server for a seeded draw under the
 * category rules and lays it out on the board, where it can still be adjusted.
 * Activation sends exactly what the board shows.
 */
function GroupDrawBoard({
  api,
  category,
  stage,
  teams,
  onActivated,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  stage: AdminStage;
  teams: AdminTeam[];
  onActivated: () => Promise<void>;
}) {
  const mutation = useAdminMutation();
  const groupCount = category.configuration.groupStage.groupCount;
  const [board, setBoard] = useState<Record<string, number | null>>({});
  const [hoverTarget, setHoverTarget] = useState<number | null | undefined>(
    undefined,
  );
  const placed = (teamId: string) => board[teamId] ?? null;
  const unassigned = teams.filter((team) => placed(team.id) === null);

  function move(teamId: string, target: number | null) {
    setBoard((current) => ({ ...current, [teamId]: target }));
  }

  async function randomDraw() {
    const configured = category.configuration.draw.method;
    const body: ExecuteDrawRequest = {
      drawSeed: randomSeed(),
      method: configured === "MANUAL" ? "RANDOM_SEEDED" : configured,
    };
    const preview = await mutation.run(
      () => adminApi.stages.previewDraw(api, stage.id, body),
      "Hasil undian acak sudah dipasang — seret untuk menyesuaikan, lalu aktifkan.",
    );
    if (!preview) return;
    const next: Record<string, number | null> = {};
    for (const group of preview.groups)
      for (const member of group.members)
        next[member.teamId] = group.displayOrder;
    setBoard(next);
  }

  async function activate() {
    if (unassigned.length > 0) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              `${unassigned.length} tim belum masuk grup: ${unassigned.map((team) => team.displayName).join(", ")}.`,
            ),
          ),
        "",
      );
      return;
    }
    const empty = Array.from({ length: groupCount }, (_, index) => index).find(
      (index) => !teams.some((team) => placed(team.id) === index),
    );
    if (empty !== undefined) {
      await mutation.run(
        () => Promise.reject(new Error(`${groupLabel(empty)} masih kosong.`)),
        "",
      );
      return;
    }
    const manualPlacement = Object.fromEntries(
      teams.map((team) => [team.id, placed(team.id) ?? 0]),
    );
    const result = await mutation.run(
      () =>
        adminApi.stages.activate(api, stage.id, {
          method: "MANUAL",
          manualPlacement,
        }),
      "Fase grup diaktifkan — jadwal pertandingan dibuat.",
    );
    if (result) await onActivated();
  }

  function dropZone(target: number | null) {
    return {
      onDragOver: (event: DragEvent) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setHoverTarget(target);
      },
      onDragLeave: () => setHoverTarget(undefined),
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        setHoverTarget(undefined);
        const teamId = event.dataTransfer.getData("text/plain");
        if (teams.some((team) => team.id === teamId)) move(teamId, target);
      },
    };
  }

  if (teams.length === 0)
    return (
      <EmptyState
        title="Belum ada tim terkonfirmasi"
        description="Konfirmasi pendaftaran di tab Pendaftaran & tim dulu."
      />
    );

  const targets = Array.from({ length: groupCount }, (_, index) => index);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
        <p className="text-sm text-slate-600">
          Tempatkan {teams.length} tim ke {groupCount} grup dengan menyeret kartu
          atau memakai pilihan grup pada kartu. Gunakan undian acak untuk susunan awal.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={mutation.pending}
            onClick={() => void randomDraw()}
          >
            <Shuffle className="size-4" />
            Undian acak
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={mutation.pending}
            onClick={() => setBoard({})}
          >
            <X className="size-4" />
            Kosongkan
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>{teams.length - unassigned.length} dari {teams.length} tim sudah ditempatkan</span>
        <Badge variant={unassigned.length === 0 ? "default" : "secondary"}>{unassigned.length === 0 ? "Susunan lengkap" : `${unassigned.length} tim belum masuk grup`}</Badge>
      </div>
      <div className="grid gap-4 xl:grid-cols-[280px_minmax(0,1fr)]">
        <DropColumn
          title={`Belum masuk grup (${unassigned.length})`}
          highlighted={hoverTarget === null}
          zone={dropZone(null)}
          muted
        >
          {unassigned.length === 0 ? (
            <p className="text-xs text-slate-400">
              Semua tim sudah ditempatkan.
            </p>
          ) : (
            unassigned.map((team) => (
              <TeamCard
                key={team.id}
                team={team}
                target={null}
                targets={targets}
                onMove={move}
              />
            ))
          )}
        </DropColumn>
        <div className="grid min-w-0 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {targets.map((index) => {
            const members = teams.filter((team) => placed(team.id) === index);
            return (
              <DropColumn
                key={index}
                title={`${groupLabel(index)} (${members.length})`}
                highlighted={hoverTarget === index}
                zone={dropZone(index)}
              >
                {members.length === 0 ? (
                  <p className="text-xs text-slate-400">Taruh tim di sini</p>
                ) : (
                  members.map((team) => (
                    <TeamCard
                      key={team.id}
                      team={team}
                      target={index}
                      targets={targets}
                      onMove={move}
                    />
                  ))
                )}
              </DropColumn>
            );
          })}
        </div>
      </div>
      <Feedback error={mutation.error} />
      <div className="flex flex-col gap-3 rounded-2xl border border-brand-200 bg-brand-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-xl text-sm leading-relaxed text-brand-900">Periksa pembagian tim sebelum mengaktifkan. Susunan ini akan disimpan dan aturan babak dikunci.</p>
      <ConfirmAction
        label="Aktifkan fase grup"
        title="Aktifkan fase grup dengan susunan ini?"
        description="Grup disimpan persis seperti susunan ini, aturan dikunci, dan pertandingan setengah kompetisi dibuat."
        pending={mutation.pending}
        onConfirm={activate}
      />
      </div>
    </div>
  );
}

function DropColumn({
  title,
  highlighted,
  zone,
  muted = false,
  children,
}: {
  title: string;
  highlighted: boolean;
  zone: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    "onDragOver" | "onDragLeave" | "onDrop"
  >;
  muted?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      {...zone}
      role="group"
      aria-label={title}
      className={cn(
        "min-w-0 min-h-40 space-y-3 rounded-2xl border-2 border-dashed p-3 motion-safe:transition-colors",
        muted ? "border-slate-200 bg-slate-50" : "border-slate-200 bg-slate-50/40",
        highlighted && "border-brand-500 bg-brand-50",
      )}
    >
      <p className="border-b border-slate-200 pb-3 text-sm font-semibold text-slate-800">{title}</p>
      {children}
    </div>
  );
}

function TeamCard({
  team,
  target,
  targets,
  onMove,
}: {
  team: AdminTeam;
  target: number | null;
  targets: number[];
  onMove: (teamId: string, target: number | null) => void;
}) {
  return (
    <div
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("text/plain", team.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      className="grid min-w-0 cursor-grab grid-cols-[16px_minmax(0,1fr)] items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm shadow-sm motion-safe:transition-shadow hover:shadow-md active:cursor-grabbing"
    >
      <GripVertical className="size-4 shrink-0 text-slate-400" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{team.displayName}</p>
        <p className="truncate text-xs text-slate-500">
          {[team.seed ? `Unggulan ${team.seed}` : null, team.clubName]
            .filter(Boolean)
            .join(" · ") || "Bukan unggulan"}
        </p>
      </div>
      <select
        aria-label={`Pindahkan ${team.displayName}`}
        className={cn(selectClassName, "col-span-2 h-10 w-full text-xs")}
        value={target === null ? "" : String(target)}
        onChange={(event) =>
          onMove(
            team.id,
            event.target.value === "" ? null : Number(event.target.value),
          )
        }
      >
        <option value="">Belum ditempatkan</option>
        {targets.map((index) => (
          <option key={index} value={index}>
            {groupLabel(index)}
          </option>
        ))}
      </select>
    </div>
  );
}

function GroupsView({
  groups,
  teamNames,
}: {
  groups: Group[];
  teamNames: Map<string, string>;
}) {
  return (
    <div>
      <h3 className="mb-3 font-semibold">Grup</h3>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {[...groups]
          .sort((a, b) => a.displayOrder - b.displayOrder)
          .map((group) => (
            <div
              key={group.id}
              className="overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <p className="font-semibold">{group.name}</p>
                <Badge variant="outline">
                  {GROUP_STATUS_LABEL[group.status]}
                </Badge>
              </div>
              {group.memberships.map((member) => (
                <p key={member.teamId} className="flex items-start gap-3 rounded-lg px-2 py-2 text-sm text-slate-700 odd:bg-slate-50">
                  <span className="text-xs leading-5 tabular-nums text-slate-400">{member.position}.</span>
                  <span className="min-w-0 break-words">{teamNames.get(member.teamId) ?? member.teamId}</span>
                </p>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}

function FixturesView({
  matches,
  teamNames,
}: {
  matches: MatchSummary[];
  teamNames: Map<string, string>;
}) {
  return (
    <div>
      <h3 className="mb-3 font-semibold">Jadwal pertandingan</h3>
      {matches.length === 0 ? (
        <EmptyState title="Belum ada pertandingan" />
      ) : (
        <Table className="min-w-[580px]">
          <TableHeader className="bg-slate-50 text-xs uppercase tracking-wide">
            <TableRow>
              <TableHead>Putaran</TableHead>
              <TableHead>Pertandingan</TableHead>
              <TableHead>Hasil</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {matches.map((match) => (
              <TableRow key={match.id}>
                <TableCell>{match.roundLabel}</TableCell>
                <TableCell className="min-w-52">
                  <p className="font-medium text-slate-800">{teamNames.get(match.homeTeamId ?? "") ?? "Belum ditentukan"}</p>
                  <span className="text-[10px] uppercase text-slate-400">vs</span>
                  <p className="font-medium text-slate-800">{teamNames.get(match.awayTeamId ?? "") ?? "Belum ditentukan"}</p>
                </TableCell>
                <TableCell className="whitespace-nowrap font-semibold tabular-nums">
                  {match.status === "COMPLETED"
                    ? `${scoreOf(match).home}–${scoreOf(match).away}${isTie(match) ? " partai" : ""}`
                    : "—"}
                </TableCell>
                <TableCell>
                  <Badge variant="outline">
                    {enumLabel(matchStatusLabel, match.status)}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Knockout stage
// ---------------------------------------------------------------------------

function KnockoutStagePanel({
  api,
  category,
  stage,
  teams,
  groupStageId,
  onChanged,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  stage: AdminStage;
  teams: AdminTeam[];
  groupStageId: string | null;
  onChanged: () => Promise<unknown>;
}) {
  const mutation = useAdminMutation();
  const bracket = useAdminResource(
    () =>
      stage.status === "PENDING"
        ? Promise.resolve(null)
        : adminApi.competition
            .bracket(api, category.id)
            .catch((error: unknown) => {
              if (error instanceof ApiClientError && error.status === 404)
                return null;
              throw error;
            }),
    [api, category.id, stage.status],
  );
  useRealtimeInvalidation({ scope: "CATEGORY", id: category.id }, () => {
    void bracket.reload();
  });

  async function activate() {
    const result = await mutation.run(
      () => adminApi.stages.activate(api, stage.id),
      "Babak gugur diaktifkan — tempatkan tim yang lolos ke bagan.",
    );
    if (result) await onChanged();
  }
  async function complete() {
    const result = await mutation.run(
      () => adminApi.stages.complete(api, stage.id),
      "Babak gugur selesai.",
    );
    if (result) await onChanged();
  }

  return (
    <Card className="min-w-0 rounded-3xl shadow-sm">
      <StageHeader
        stage={stage}
        description="Bagan sistem gugur: kalah sekali langsung tersingkir, sampai tersisa satu juara."
      />
      <CardContent className="space-y-4 p-4 sm:p-6">
        {stage.status === "PENDING" && (
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
            <p className="text-sm text-slate-600">
              {groupStageId
                ? "Aktifkan setelah fase grup selesai: klasemen akhir menentukan siapa yang lolos (juara grup, runner-up, …)."
                : "Aktifkan untuk menempatkan tim terkonfirmasi ke bagan."}
            </p>
            <ConfirmAction
              label="Aktifkan babak gugur"
              title="Aktifkan babak gugur?"
              description="Server mengecek bahwa babak sebelumnya sudah selesai dan tim yang lolos sudah pasti."
              pending={mutation.pending}
              onConfirm={activate}
            />
          </div>
        )}
        {stage.status !== "PENDING" &&
          (bracket.loading && !bracket.data ? (
            <LoadingState label="Memuat bagan…" />
          ) : bracket.data ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50 p-4">
              <div className="flex items-center gap-3">
                <Trophy className="size-6 text-brand-700" />
                <div>
                  <p className="font-semibold text-brand-900">
                    Bagan sudah dibuat · {bracket.data.bracket.size} posisi
                  </p>
                  <p className="text-sm text-brand-800">
                    {
                      bracket.data.matches.filter(
                        (match) => match.status === "COMPLETED",
                      ).length
                    }{" "}
                    dari {bracket.data.matches.length} pertandingan gugur
                    selesai.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link href="?tab=bracket">Buka bagan</Link>
                </Button>
                {stage.status === "ACTIVE" && (
                  <ConfirmAction
                    label="Selesaikan babak gugur"
                    title="Selesaikan babak gugur?"
                    description="Semua pertandingan di bagan harus sudah selesai."
                    pending={mutation.pending}
                    onConfirm={complete}
                  />
                )}
              </div>
            </div>
          ) : stage.status === "ACTIVE" ? (
            <BracketPlacementBoard
              api={api}
              category={category}
              stage={stage}
              teams={teams}
              groupStageId={groupStageId}
              onGenerated={async () => {
                await bracket.reload();
                await onChanged();
              }}
            />
          ) : (
            <EmptyState title="Belum ada bagan" />
          ))}
        <Feedback
          error={
            mutation.error ??
            (bracket.error ? errorMessage(bracket.error) : null)
          }
        />
        {stage.status === "PENDING" ? null : <ResetStage api={api} category={category} stage={stage} onChanged={onChanged} />}
      </CardContent>
    </Card>
  );
}

const RANK_LABEL = ["Juara", "Runner-up", "Ke-3", "Ke-4", "Ke-5", "Ke-6"];

function qualifierLabel(
  qualifier: Qualifier,
  groupNames: Map<string, string>,
): string {
  const group = groupNames.get(qualifier.groupId);
  if (group === undefined) return `Unggulan ${qualifier.seed}`;
  const rank = RANK_LABEL[qualifier.groupRank - 1] ?? `#${qualifier.groupRank}`;
  return `${rank} · ${group}${qualifier.viaBestThird ? " (peringkat terbaik)" : ""}`;
}

/**
 * Qualifiers (labelled by how they qualified) are dragged into first-round slots;
 * an empty slot is a bye. "Auto" uses the category's seeding strategy and "Random"
 * a random draw — both only fill the board, which can still be changed. Generation
 * sends exactly the board.
 */
function BracketPlacementBoard({
  api,
  category,
  stage,
  teams,
  groupStageId,
  onGenerated,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  stage: AdminStage;
  teams: AdminTeam[];
  groupStageId: string | null;
  onGenerated: () => Promise<void>;
}) {
  const mutation = useAdminMutation();
  const setup = useAdminResource(async (): Promise<{
    qualification: QualificationResult;
    groupNames: Map<string, string>;
    size: number;
  } | null> => {
    const [qualification, groups] = await Promise.all([
      adminApi.competition.qualification(api, category.id),
      groupStageId
        ? adminApi.stages.groups(api, groupStageId).then((page) => page.data)
        : Promise.resolve([] as Group[]),
    ]);
    if (qualification.status !== "RESOLVED")
      return { qualification, groupNames: new Map(), size: 0 };
    const preview = await adminApi.stages.previewBracket(api, stage.id, {
      seedingStrategy: "RANDOM",
      // Only the size is wanted here; a manual bye policy would need picks first.
      byePolicy: "TOP_SEEDS",
      drawSeed: 1,
    });
    return {
      qualification,
      groupNames: new Map(groups.map((group) => [group.id, group.name])),
      size: preview.size,
    };
  }, [api, category.id, groupStageId, stage.id]);
  const [board, setBoard] = useState<Record<number, string | null>>({});
  const [byePicks, setByePicks] = useState<string[]>([]);
  const [hoverSlot, setHoverSlot] = useState<number | null | undefined>(
    undefined,
  );

  if (!setup.data)
    return setup.error ? (
      <ErrorState description={errorMessage(setup.error)} />
    ) : (
      <LoadingState label="Memuat tim yang lolos…" />
    );
  const { qualification, groupNames, size } = setup.data;
  if (qualification.status !== "RESOLVED")
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p className="font-semibold">Tim yang lolos belum pasti</p>
        <p className="mt-1">{qualification.message}</p>
        <p className="mt-1">
          Selesaikan pertandingan grup, atau putuskan hasil seri di{" "}
          <Link className="font-semibold underline" href="?tab=standings">
            tab Klasemen
          </Link>
          .
        </p>
      </div>
    );

  const teamNames = new Map(teams.map((team) => [team.id, team.displayName]));
  const qualifiers = qualification.qualifiers;
  const slotOf = (teamId: string) =>
    Number(
      Object.entries(board).find(([, value]) => value === teamId)?.[0] ?? 0,
    ) || null;
  const unplaced = qualifiers.filter(
    (qualifier) => slotOf(qualifier.teamId) === null,
  );
  const slots = Array.from({ length: size }, (_, index) => index + 1);
  const byeCount = Math.max(0, size - qualifiers.length);
  const byePolicy = category.configuration.knockout.byePolicy ?? "TOP_SEEDS";
  const picksByes = byePolicy === "MANUAL" && byeCount > 0;

  function toggleBye(teamId: string) {
    setByePicks((current) =>
      current.includes(teamId)
        ? current.filter((id) => id !== teamId)
        : current.length >= byeCount
          ? current
          : [...current, teamId],
    );
  }

  /**
   * Moves a team into a slot. A team already in that slot swaps into the slot the
   * moved team came from, or goes back to the list if it came from the list.
   */
  function place(teamId: string, slot: number | null) {
    setBoard((current) => {
      const next = { ...current };
      const from = Object.keys(next)
        .map(Number)
        .find((key) => next[key] === teamId);
      if (from !== undefined) delete next[from];
      if (slot === null) return next;
      const occupant = next[slot] ?? null;
      next[slot] = teamId;
      if (occupant !== null && occupant !== teamId && from !== undefined)
        next[from] = occupant;
      return next;
    });
  }

  async function fill(strategy: "AUTO" | "RANDOM") {
    const configured = category.configuration.knockout.seedingStrategy;
    const seedingStrategy =
      strategy === "RANDOM"
        ? "RANDOM"
        : configured === "MANUAL"
          ? "CROSS_GROUP"
          : configured;
    if (picksByes && byePicks.length !== byeCount) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              `Pilih ${byeCount} tim penerima bye dulu (baru ${byePicks.length}).`,
            ),
          ),
        "",
      );
      return;
    }
    const preview = await mutation.run(
      () =>
        adminApi.stages.previewBracket(api, stage.id, {
          seedingStrategy,
          drawSeed: randomSeed(),
          ...(picksByes ? { byeTeamIds: byePicks } : {}),
        }),
      strategy === "RANDOM"
        ? "Bagan acak sudah dipasang — seret untuk menyesuaikan, lalu buat bagan."
        : "Tim ditempatkan sesuai aturan unggulan — seret untuk menyesuaikan, lalu buat bagan.",
    );
    if (!preview) return;
    const next: Record<number, string | null> = {};
    for (const pair of preview.firstRoundPairings) {
      if (pair.teamIdA) next[pair.slotIndexA] = pair.teamIdA;
      if (pair.teamIdB) next[pair.slotIndexB] = pair.teamIdB;
    }
    setBoard(next);
  }

  async function generate() {
    if (unplaced.length > 0) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              `${unplaced.length} tim yang lolos belum ditempatkan di bagan.`,
            ),
          ),
        "",
      );
      return;
    }
    const manualPlacement = Object.fromEntries(
      Object.entries(board).filter(([, teamId]) => teamId !== null),
    ) as Record<string, string>;
    const result = await mutation.run(
      () =>
        adminApi.stages.generateBracket(api, stage.id, {
          seedingStrategy: "MANUAL",
          manualPlacement,
        }),
      "Bagan dibuat — pertandingan gugur sudah dibuat.",
    );
    if (result) await onGenerated();
  }

  function dropZone(slot: number | null) {
    return {
      onDragOver: (event: DragEvent) => {
        event.preventDefault();
        setHoverSlot(slot);
      },
      onDragLeave: () => setHoverSlot(undefined),
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        setHoverSlot(undefined);
        const teamId = event.dataTransfer.getData("text/plain");
        if (qualifiers.some((qualifier) => qualifier.teamId === teamId))
          place(teamId, slot);
      },
    };
  }

  const label = (teamId: string) => {
    const qualifier = qualifiers.find((item) => item.teamId === teamId)!;
    return qualifierLabel(qualifier, groupNames);
  };

  function chip(teamId: string, slot: number | null) {
    return (
      <div
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", teamId);
          event.dataTransfer.effectAllowed = "move";
        }}
        className="grid min-w-0 cursor-grab grid-cols-[16px_minmax(0,1fr)] items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm shadow-sm motion-safe:transition-shadow hover:shadow-md active:cursor-grabbing"
      >
        <GripVertical className="size-4 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {teamNames.get(teamId) ?? teamId}
          </p>
          <p className="truncate text-xs text-brand-700">{label(teamId)}</p>
        </div>
        <select
          aria-label={`Posisi untuk ${teamNames.get(teamId) ?? teamId}`}
          className={cn(selectClassName, "col-span-2 h-10 w-full text-xs")}
          value={slot === null ? "" : String(slot)}
          onChange={(event) =>
            place(
              teamId,
              event.target.value === "" ? null : Number(event.target.value),
            )
          }
        >
          <option value="">Belum ditempatkan</option>
          {slots.map((option) => (
            <option key={option} value={option}>
              Posisi {option}
            </option>
          ))}
        </select>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
        <p className="text-sm text-slate-600">
          {qualifiers.length} tim lolos, bagan {size} posisi. Seret setiap tim
          ke posisi babak pertama atau gunakan pilihan posisi pada kartu.
          Posisi kosong berarti lawannya mendapat bye.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={mutation.pending}
            onClick={() => void fill("AUTO")}
          >
            <Wand2 className="size-4" />
            Otomatis (aturan unggulan)
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={mutation.pending}
            onClick={() => void fill("RANDOM")}
          >
            <Shuffle className="size-4" />
            Acak
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={mutation.pending}
            onClick={() => setBoard({})}
          >
            <X className="size-4" />
            Kosongkan
          </Button>
        </div>
      </div>
      {byeCount > 0 ? (
        picksByes ? (
          <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
            <div>
              <p className="text-sm font-semibold text-amber-900">
                Pilih penerima bye ({byePicks.length}/{byeCount})
              </p>
              <p className="mt-1 text-xs text-amber-800">
                Aturan bye kategori ini manual. Tim yang dipilih langsung lolos ke
                babak berikutnya. Pilih dulu, lalu tekan Otomatis atau Acak.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {qualifiers.map((qualifier) => {
                const picked = byePicks.includes(qualifier.teamId);
                return (
                  <button
                    key={qualifier.teamId}
                    type="button"
                    aria-pressed={picked}
                    disabled={!picked && byePicks.length >= byeCount}
                    onClick={() => toggleBye(qualifier.teamId)}
                    className={cn(
                      "min-h-10 rounded-full border px-3 py-1.5 text-left text-xs disabled:opacity-40",
                      picked
                        ? "border-amber-500 bg-amber-500 font-semibold text-white"
                        : "border-amber-200 bg-white text-slate-700",
                    )}
                  >
                    {teamNames.get(qualifier.teamId) ?? qualifier.teamId}
                    <span className={picked ? "text-amber-50" : "text-slate-400"}>
                      {" · "}
                      {qualifierLabel(qualifier, groupNames)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-600">
            {byeCount} tim mendapat bye —{" "}
            {byePolicy === "RANDOM"
              ? "dipilih acak saat menekan Otomatis atau Acak."
              : "diberikan ke unggulan teratas."}
          </p>
        )
      ) : null}
      <div className="grid gap-4 xl:grid-cols-[280px_minmax(0,1fr)]">
        <DropColumn
          title={`Tim lolos yang belum ditempatkan (${unplaced.length})`}
          highlighted={hoverSlot === null}
          zone={dropZone(null)}
          muted
        >
          {unplaced.length === 0 ? (
            <p className="text-xs text-slate-400">
              Semua tim lolos sudah ditempatkan.
            </p>
          ) : (
            unplaced.map((qualifier) => (
              <div key={qualifier.teamId}>{chip(qualifier.teamId, null)}</div>
            ))
          )}
        </DropColumn>
        <div className="grid gap-3 md:grid-cols-2">
          {slots
            .filter((slot) => slot % 2 === 1)
            .map((first) => (
              <div
                key={first}
                className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-slate-50/50 p-4 shadow-sm"
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Babak pertama · pertandingan {(first + 1) / 2}
                </p>
                {[first, first + 1].map((slot) => {
                  const teamId = board[slot] ?? null;
                  return (
                    <div
                      key={slot}
                      {...dropZone(slot)}
                      role="group"
                      aria-label={`Posisi ${slot}`}
                      className={cn(
                        "min-h-14 rounded-lg border-2 border-dashed p-1.5",
                        hoverSlot === slot
                          ? "border-brand-500 bg-brand-50"
                          : "border-slate-200",
                      )}
                    >
                      {teamId ? (
                        chip(teamId, slot)
                      ) : (
                        <p className="px-2 py-3 text-xs text-slate-400">
                          Posisi {slot} · kosong = BYE
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
        </div>
      </div>
      <Feedback error={mutation.error} />
      <div className="flex flex-col gap-3 rounded-2xl border border-brand-200 bg-brand-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-xl text-sm leading-relaxed text-brand-900">Periksa pasangan lawan dan posisi bye. Pertandingan akan dibuat sesuai susunan ini.</p>
      <ConfirmAction
        label="Buat bagan"
        title="Buat bagan sesuai susunan ini?"
        description="Tim ditempatkan persis seperti yang terlihat, tim dengan bye otomatis lolos, dan pertandingan gugur dibuat."
        pending={mutation.pending}
        onConfirm={generate}
      />
      </div>
    </div>
  );
}
