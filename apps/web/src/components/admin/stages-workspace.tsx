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
import { GripVertical, Shuffle, Trophy, Wand2, X } from "lucide-react";
import Link from "next/link";
import { useState, type DragEvent, type ReactNode } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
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
import { cn } from "@/lib/utils";

interface StageData {
  stages: AdminStage[];
  teams: AdminTeam[];
}

const STATUS_HELP: Record<AdminStage["status"], string> = {
  PENDING:
    "Pending — not started yet. Arrange the teams below, then activate to create the matches.",
  ACTIVE: "Active — matches are being played.",
  COMPLETED: "Completed — every match is finished and results are final.",
};

/** "Group A", "Group B", … — the same letters the server gives drawn groups. */
function groupLabel(index: number): string {
  let value = index;
  let name = "";
  do {
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return `Group ${name}`;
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
      <LoadingState label="Loading competition stages…" />
    );
  const { stages, teams } = resource.data;
  const groupStage = stages.find((stage) => stage.type === "GROUP") ?? null;

  async function createPlan() {
    const result = await mutation.run(
      () => adminApi.stages.createPlan(api, category.id),
      "Stage plan created.",
    );
    if (result) resource.setData({ ...resource.data!, stages: result.data });
  }

  return (
    <div className="space-y-5">
      <Feedback error={mutation.error} />
      {stages.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No stage plan yet</CardTitle>
            <CardDescription>
              Creates the stages this category&apos;s format needs: a group
              stage then a knockout stage (Group + knockout), or a knockout
              stage only (Single elimination). Confirm the teams first.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              disabled={mutation.pending}
              onClick={() => void createPlan()}
            >
              {mutation.pending ? "Creating…" : "Create stage plan"}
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
    <CardHeader>
      <div className="flex items-start justify-between gap-3">
        <div>
          <CardTitle>
            {stage.sequence}. {stage.name}
          </CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
        <Badge variant={stage.status === "ACTIVE" ? "default" : "outline"}>
          {stage.status}
        </Badge>
      </div>
      <p className="text-xs text-slate-500">{STATUS_HELP[stage.status]}</p>
    </CardHeader>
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
  onChanged,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  stage: AdminStage;
  teams: AdminTeam[];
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

  async function complete() {
    const result = await mutation.run(
      () => adminApi.stages.complete(api, stage.id),
      "Group stage completed — the knockout stage can now be activated.",
    );
    if (result) await onChanged();
  }

  return (
    <Card>
      <StageHeader
        stage={stage}
        description="Round-robin groups: every team plays every other team in its group."
      />
      <CardContent className="space-y-5">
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
          <LoadingState label="Loading groups and fixtures…" />
        ) : structure.data && structure.data.groups.length > 0 ? (
          <>
            <GroupsView groups={structure.data.groups} teamNames={teamNames} />
            <FixturesView
              matches={structure.data.matches}
              teamNames={teamNames}
            />
            {stage.status === "ACTIVE" && (
              <ConfirmAction
                label="Complete group stage"
                title="Complete group stage?"
                description="Every group match must be finished (or walked over). Standings are then final and decide who qualifies."
                pending={mutation.pending}
                onConfirm={complete}
              />
            )}
          </>
        ) : (
          <EmptyState title="No groups generated" />
        )}
        <Feedback error={mutation.error} />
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
      "Random draw placed on the board — drag to adjust, then activate.",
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
              `${unassigned.length} team(s) are not in a group yet: ${unassigned.map((team) => team.displayName).join(", ")}.`,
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
        () => Promise.reject(new Error(`${groupLabel(empty)} is empty.`)),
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
      "Group stage activated — fixtures generated.",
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
        title="No confirmed teams"
        description="Confirm registrations in the Registrations & teams tab first."
      />
    );

  const targets = Array.from({ length: groupCount }, (_, index) => index);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3">
        <p className="text-sm text-slate-600">
          Drag each team into a group ({teams.length} teams, {groupCount}{" "}
          groups). Seeds and clubs are shown to help you balance the groups.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={mutation.pending}
            onClick={() => void randomDraw()}
          >
            <Shuffle className="size-4" />
            Random draw
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={mutation.pending}
            onClick={() => setBoard({})}
          >
            <X className="size-4" />
            Clear
          </Button>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <DropColumn
          title={`Not in a group (${unassigned.length})`}
          highlighted={hoverTarget === null}
          zone={dropZone(null)}
          muted
        >
          {unassigned.length === 0 ? (
            <p className="text-xs text-slate-400">Every team is placed.</p>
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
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
                  <p className="text-xs text-slate-400">Drop teams here</p>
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
      <ConfirmAction
        label="Activate group stage"
        title="Activate group stage with these groups?"
        description="The groups are saved exactly as arranged, the rules are frozen and the round-robin matches are created."
        pending={mutation.pending}
        onConfirm={activate}
      />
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
        "min-h-32 space-y-2 rounded-xl border-2 border-dashed p-3 transition-colors",
        muted ? "border-slate-200 bg-slate-50" : "border-slate-300 bg-white",
        highlighted && "border-emerald-500 bg-emerald-50",
      )}
    >
      <p className="text-sm font-semibold text-slate-800">{title}</p>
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
      className="flex cursor-grab items-center gap-2 rounded-lg border border-slate-200 bg-white p-2 text-sm shadow-sm active:cursor-grabbing"
    >
      <GripVertical className="size-4 shrink-0 text-slate-400" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{team.displayName}</p>
        <p className="truncate text-xs text-slate-500">
          {[team.seed ? `Seed ${team.seed}` : null, team.clubName]
            .filter(Boolean)
            .join(" · ") || "Unseeded"}
        </p>
      </div>
      <select
        aria-label={`Move ${team.displayName}`}
        className={cn(selectClassName, "h-8 w-28 text-xs")}
        value={target === null ? "" : String(target)}
        onChange={(event) =>
          onMove(
            team.id,
            event.target.value === "" ? null : Number(event.target.value),
          )
        }
      >
        <option value="">Not placed</option>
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
      <h3 className="mb-3 font-semibold">Groups</h3>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {[...groups]
          .sort((a, b) => a.displayOrder - b.displayOrder)
          .map((group) => (
            <div
              key={group.id}
              className="rounded-xl border border-slate-200 p-4"
            >
              <div className="mb-2 flex justify-between">
                <p className="font-semibold">{group.name}</p>
                <Badge variant="outline">{group.status}</Badge>
              </div>
              {group.memberships.map((member) => (
                <p key={member.teamId} className="text-sm text-slate-600">
                  {member.position}.{" "}
                  {teamNames.get(member.teamId) ?? member.teamId}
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
      <h3 className="mb-3 font-semibold">Generated fixtures</h3>
      {matches.length === 0 ? (
        <EmptyState title="No fixtures" />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Round</TableHead>
              <TableHead>Match</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {matches.map((match) => (
              <TableRow key={match.id}>
                <TableCell>{match.roundLabel}</TableCell>
                <TableCell>
                  {teamNames.get(match.homeTeamId ?? "") ?? "TBD"} vs{" "}
                  {teamNames.get(match.awayTeamId ?? "") ?? "TBD"}
                </TableCell>
                <TableCell>
                  {match.status === "COMPLETED"
                    ? `${match.homeSetsWon}–${match.awaySetsWon}`
                    : "—"}
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{match.status}</Badge>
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
      "Knockout stage activated — place the qualifiers in the bracket.",
    );
    if (result) await onChanged();
  }
  async function complete() {
    const result = await mutation.run(
      () => adminApi.stages.complete(api, stage.id),
      "Knockout stage completed.",
    );
    if (result) await onChanged();
  }

  return (
    <Card>
      <StageHeader
        stage={stage}
        description="Single-elimination bracket: lose once and you are out, until a champion remains."
      />
      <CardContent className="space-y-4">
        {stage.status === "PENDING" && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-4">
            <p className="text-sm text-slate-600">
              {groupStageId
                ? "Activate after the group stage is completed: the final standings decide who qualifies (group winners, runners-up, …)."
                : "Activate to place the confirmed teams into the bracket."}
            </p>
            <ConfirmAction
              label="Activate knockout stage"
              title="Activate knockout stage?"
              description="The server checks that the previous stage is completed and the qualifiers are decided."
              pending={mutation.pending}
              onConfirm={activate}
            />
          </div>
        )}
        {stage.status !== "PENDING" &&
          (bracket.loading && !bracket.data ? (
            <LoadingState label="Loading bracket…" />
          ) : bracket.data ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="flex items-center gap-3">
                <Trophy className="size-6 text-emerald-700" />
                <div>
                  <p className="font-semibold text-emerald-900">
                    Bracket generated · {bracket.data.bracket.size} slots
                  </p>
                  <p className="text-sm text-emerald-800">
                    {bracket.data.matches.filter((match) => match.status === "COMPLETED").length}{" "}
                    of {bracket.data.matches.length} knockout matches finished.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link href="?tab=bracket">Open bracket</Link>
                </Button>
                {stage.status === "ACTIVE" && (
                  <ConfirmAction
                    label="Complete knockout"
                    title="Complete knockout stage?"
                    description="Every bracket match must be finished."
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
            <EmptyState title="No bracket" />
          ))}
        <Feedback error={mutation.error ?? (bracket.error ? errorMessage(bracket.error) : null)} />
      </CardContent>
    </Card>
  );
}

const RANK_LABEL = ["Winner", "Runner-up", "3rd", "4th", "5th", "6th"];

function qualifierLabel(
  qualifier: Qualifier,
  groupNames: Map<string, string>,
): string {
  const group = groupNames.get(qualifier.groupId);
  if (group === undefined) return `Seed ${qualifier.seed}`;
  const rank =
    RANK_LABEL[qualifier.groupRank - 1] ?? `#${qualifier.groupRank}`;
  return `${rank} · ${group}${qualifier.viaBestThird ? " (best ranked)" : ""}`;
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
      drawSeed: 1,
    });
    return {
      qualification,
      groupNames: new Map(groups.map((group) => [group.id, group.name])),
      size: preview.size,
    };
  }, [api, category.id, groupStageId, stage.id]);
  const [board, setBoard] = useState<Record<number, string | null>>({});
  const [hoverSlot, setHoverSlot] = useState<number | null | undefined>(
    undefined,
  );

  if (!setup.data)
    return setup.error ? (
      <ErrorState description={errorMessage(setup.error)} />
    ) : (
      <LoadingState label="Loading qualifiers…" />
    );
  const { qualification, groupNames, size } = setup.data;
  if (qualification.status !== "RESOLVED")
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p className="font-semibold">Qualifiers are not decided yet</p>
        <p className="mt-1">{qualification.message}</p>
        <p className="mt-1">
          Finish the group matches, or resolve the tie in the{" "}
          <Link className="font-semibold underline" href="?tab=standings">
            Standings tab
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
    const preview = await mutation.run(
      () =>
        adminApi.stages.previewBracket(api, stage.id, {
          seedingStrategy,
          drawSeed: randomSeed(),
        }),
      strategy === "RANDOM"
        ? "Random bracket placed — drag to adjust, then generate."
        : `Placed by ${seedingStrategy.replaceAll("_", " ").toLowerCase()} seeding — drag to adjust, then generate.`,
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
              `${unplaced.length} qualifier(s) are not in the bracket yet.`,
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
      "Bracket generated — knockout matches created.",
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
        className="flex cursor-grab items-center gap-2 rounded-lg border border-slate-200 bg-white p-2 text-sm shadow-sm active:cursor-grabbing"
      >
        <GripVertical className="size-4 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {teamNames.get(teamId) ?? teamId}
          </p>
          <p className="truncate text-xs text-emerald-700">{label(teamId)}</p>
        </div>
        <select
          aria-label={`Slot for ${teamNames.get(teamId) ?? teamId}`}
          className={cn(selectClassName, "h-8 w-24 text-xs")}
          value={slot === null ? "" : String(slot)}
          onChange={(event) =>
            place(
              teamId,
              event.target.value === "" ? null : Number(event.target.value),
            )
          }
        >
          <option value="">Not placed</option>
          {slots.map((option) => (
            <option key={option} value={option}>
              Slot {option}
            </option>
          ))}
        </select>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3">
        <p className="text-sm text-slate-600">
          {qualifiers.length} qualifiers, bracket of {size}. Drag each team
          into a first-round slot; an empty slot means the opponent gets a bye.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={mutation.pending}
            onClick={() => void fill("AUTO")}
          >
            <Wand2 className="size-4" />
            Auto (seeding rules)
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={mutation.pending}
            onClick={() => void fill("RANDOM")}
          >
            <Shuffle className="size-4" />
            Random
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={mutation.pending}
            onClick={() => setBoard({})}
          >
            <X className="size-4" />
            Clear
          </Button>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <DropColumn
          title={`Qualifiers to place (${unplaced.length})`}
          highlighted={hoverSlot === null}
          zone={dropZone(null)}
          muted
        >
          {unplaced.length === 0 ? (
            <p className="text-xs text-slate-400">Every qualifier is placed.</p>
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
                className="space-y-2 rounded-xl border border-slate-200 bg-white p-3"
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  First round · match {(first + 1) / 2}
                </p>
                {[first, first + 1].map((slot) => {
                  const teamId = board[slot] ?? null;
                  return (
                    <div
                      key={slot}
                      {...dropZone(slot)}
                      role="group"
                      aria-label={`Slot ${slot}`}
                      className={cn(
                        "min-h-14 rounded-lg border-2 border-dashed p-1.5",
                        hoverSlot === slot
                          ? "border-emerald-500 bg-emerald-50"
                          : "border-slate-200",
                      )}
                    >
                      {teamId ? (
                        chip(teamId, slot)
                      ) : (
                        <p className="px-2 py-3 text-xs text-slate-400">
                          Slot {slot} · empty = BYE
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
      <ConfirmAction
        label="Generate bracket"
        title="Generate the bracket as arranged?"
        description="Teams are placed exactly as shown, byes advance automatically and the knockout matches are created."
        pending={mutation.pending}
        onConfirm={generate}
      />
    </div>
  );
}
