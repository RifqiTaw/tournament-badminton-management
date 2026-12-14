"use client";

import type { AdminMatchDetail, AdminTeam } from "@tournament/contracts";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Feedback } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useAdminMutation } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";
import {
  inPlayOrder,
  lineupNames,
  rubberStatus,
  rubberTitle,
  type RubberTone,
} from "@/lib/team-tie";

const TONE_CLASS: Record<RubberTone, string> = {
  live: "bg-sky-50 text-sky-800 ring-sky-600/20",
  done: "bg-slate-100 text-slate-700 ring-slate-600/15",
  dead: "bg-rose-50 text-rose-800 ring-rose-600/20",
  pending: "bg-amber-50 text-amber-800 ring-amber-600/20",
};

export function RubberStatusBadge({
  rubber,
  tie,
}: {
  rubber: Pick<AdminMatchDetail, "status">;
  tie: Pick<AdminMatchDetail, "status" | "resultType">;
}) {
  const status = rubberStatus(rubber, tie);
  return (
    <Badge
      variant="outline"
      className={`border-0 px-2.5 py-1 ring-1 ring-inset ${TONE_CLASS[status.tone]}`}
    >
      {status.label}
    </Badge>
  );
}

function rosterOf(teams: readonly AdminTeam[], teamId: string | null) {
  return teams.find((team) => team.id === teamId)?.roster ?? null;
}

/** A side's lineup as text, or why there is none yet. */
function lineupText(
  ids: readonly string[] | null,
  roster: AdminTeam["roster"],
): string {
  const names = lineupNames(ids, roster);
  return names === null ? "belum diisi" : names.join(" / ");
}

/**
 * The rubbers of one tie: status, result, who is on court, and — until a rubber starts —
 * the lineup form. Lineups can only be drawn from each squad's registered roster.
 */
export function TieRubbersCard({
  api,
  tie,
  rubbers,
  teams,
  teamName,
  tournamentId,
  onChanged,
}: {
  api: ApiClient;
  tie: AdminMatchDetail;
  rubbers: readonly AdminMatchDetail[];
  teams: readonly AdminTeam[];
  teamName: (id: string | null) => string;
  tournamentId: string | null;
  onChanged: () => void;
}) {
  const ordered = inPlayOrder(rubbers);
  const decided = tie.status === "COMPLETED" || tie.status === "CANCELLED";
  const ready = ordered.filter(
    (rubber) => rubber.homeLineup !== null && rubber.awayLineup !== null,
  ).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Partai</CardTitle>
        <CardDescription>
          {decided
            ? "Pemenang beregu sudah ditentukan; partai yang belum dimainkan tidak akan dimainkan lagi."
            : `Pemenang beregu ditentukan lewat partai terbanyak. Susunan pemain terisi ${ready} dari ${ordered.length} partai.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {ordered.length === 0 ? (
          <p className="text-sm text-slate-500">
            Belum ada partai untuk pertandingan ini.
          </p>
        ) : null}
        {ordered.map((rubber) => (
          <RubberRow
            key={rubber.id}
            api={api}
            tie={tie}
            rubber={rubber}
            teams={teams}
            teamName={teamName}
            tournamentId={tournamentId}
            onChanged={onChanged}
          />
        ))}
      </CardContent>
    </Card>
  );
}

function RubberRow({
  api,
  tie,
  rubber,
  teams,
  teamName,
  tournamentId,
  onChanged,
}: {
  api: ApiClient;
  tie: AdminMatchDetail;
  rubber: AdminMatchDetail;
  teams: readonly AdminTeam[];
  teamName: (id: string | null) => string;
  tournamentId: string | null;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const status = rubberStatus(rubber, tie);
  const homeRoster = rosterOf(teams, rubber.homeTeamId);
  const awayRoster = rosterOf(teams, rubber.awayTeamId);
  const editable =
    (rubber.status === "SCHEDULED" || rubber.status === "READY") &&
    tie.status !== "COMPLETED" &&
    tie.status !== "CANCELLED" &&
    rubber.homeTeamId !== null &&
    rubber.awayTeamId !== null;
  const played = rubber.status === "COMPLETED" || rubber.status === "IN_PROGRESS";
  return (
    <div
      className={`rounded-xl border p-4 ${status.tone === "dead" ? "border-rose-100 bg-rose-50/40" : "border-slate-200"}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">{rubberTitle(rubber)}</p>
          {status.hint ? (
            <p className="mt-0.5 text-xs text-slate-500">{status.hint}</p>
          ) : null}
        </div>
        <RubberStatusBadge rubber={rubber} tie={tie} />
      </div>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-slate-500">{teamName(rubber.homeTeamId)}</dt>
          <dd>{lineupText(rubber.homeLineup, homeRoster)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">{teamName(rubber.awayTeamId)}</dt>
          <dd>{lineupText(rubber.awayLineup, awayRoster)}</dd>
        </div>
      </dl>
      {played ? (
        <p className="mt-3 text-sm">
          <span className="font-mono font-semibold">
            {rubber.homeSetsWon}–{rubber.awaySetsWon}
          </span>{" "}
          <span className="text-slate-500">gim</span>
          {rubber.winnerTeamId ? (
            <span className="text-slate-600">
              {" "}
              · Pemenang: {teamName(rubber.winnerTeamId)}
            </span>
          ) : null}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {editable ? (
          <Button
            size="sm"
            variant="outline"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {rubber.homeLineup === null ? "Atur susunan" : "Ubah susunan"}
          </Button>
        ) : null}
        <Button asChild size="sm" variant="ghost">
          <Link
            href={`/admin/matches/${rubber.id}${tournamentId ? `?tournamentId=${encodeURIComponent(tournamentId)}` : ""}`}
          >
            Kelola partai
          </Link>
        </Button>
      </div>
      {editing && editable ? (
        <LineupForm
          api={api}
          rubber={rubber}
          teamName={teamName}
          homeRoster={homeRoster}
          awayRoster={awayRoster}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

function LineupForm({
  api,
  rubber,
  teamName,
  homeRoster,
  awayRoster,
  onSaved,
}: {
  api: ApiClient;
  rubber: AdminMatchDetail;
  teamName: (id: string | null) => string;
  homeRoster: AdminTeam["roster"];
  awayRoster: AdminTeam["roster"];
  onSaved: () => void;
}) {
  const size = rubber.rubberDiscipline === "SINGLES" ? 1 : 2;
  const gender = rubber.rubberGender ?? null;
  // A mixed pair is picked man first, then woman, whatever order it was saved in.
  const initial = (ids: readonly string[] | null, roster: AdminTeam["roster"]) => {
    const saved = [...(ids ?? [])];
    if (gender === "MIXED")
      saved.sort((id) => (roster?.find((member) => member.player.id === id)?.gender === "MALE" ? -1 : 1));
    return Array.from({ length: size }, (_, index) => saved[index] ?? "");
  };
  const [home, setHome] = useState(() => initial(rubber.homeLineup, homeRoster));
  const [away, setAway] = useState(() => initial(rubber.awayLineup, awayRoster));
  const mutation = useAdminMutation();
  const complete = [...home, ...away].every((id) => id !== "");

  async function save() {
    const saved = await mutation.run(
      () =>
        adminApi.matches.setLineup(api, rubber.id, {
          homePlayerIds: home,
          awayPlayerIds: away,
        }),
      "Susunan pemain disimpan.",
    );
    if (saved) onSaved();
  }

  return (
    <div className="mt-4 space-y-4 rounded-lg bg-slate-50 p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <LineupSide
          label="Kandang"
          team={teamName(rubber.homeTeamId)}
          roster={homeRoster}
          gender={gender}
          value={home}
          onChange={setHome}
        />
        <LineupSide
          label="Tamu"
          team={teamName(rubber.awayTeamId)}
          roster={awayRoster}
          gender={gender}
          value={away}
          onChange={setAway}
        />
      </div>
      <Feedback error={mutation.error} success={mutation.success} />
      <Button
        size="sm"
        disabled={!complete || mutation.pending}
        onClick={() => void save()}
      >
        {mutation.pending ? "Menyimpan…" : "Simpan susunan"}
      </Button>
    </div>
  );
}

function LineupSide({
  label,
  team,
  roster,
  gender,
  value,
  onChange,
}: {
  label: string;
  team: string;
  roster: AdminTeam["roster"];
  gender: AdminMatchDetail["rubberGender"];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const members = roster ?? [];
  /** Who may take this place: null means anyone. */
  const requiredAt = (index: number) =>
    gender === "MIXED" ? (index === 0 ? "MALE" : "FEMALE") : (gender ?? null);
  const short = value.some((_, index) => {
    const required = requiredAt(index);
    return required !== null && !members.some((member) => member.gender === required);
  });
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{team}</legend>
      {value.map((selected, index) => (
        <Field
          key={index}
          label={
            gender === "MIXED"
              ? `${label} · ${index === 0 ? "putra" : "putri"}`
              : `${label} · pemain ${index + 1}`
          }
        >
          <select
            className={selectClassName}
            value={selected}
            onChange={(event) =>
              onChange(
                value.map((entry, position) =>
                  position === index ? event.target.value : entry,
                ),
              )
            }
          >
            <option value="">Pilih dari skuad…</option>
            {members
              .filter((member) => {
                const required = requiredAt(index);
                return (
                  required === null ||
                  member.player.id === selected ||
                  !member.gender ||
                  member.gender === required
                );
              })
              .map((member) => {
                const unknown = requiredAt(index) !== null && !member.gender;
                return (
                  <option
                    key={member.player.id}
                    value={member.player.id}
                    disabled={
                      member.player.id !== selected &&
                      (unknown || value.includes(member.player.id))
                    }
                  >
                    {member.player.displayName ?? member.player.fullName}
                    {unknown ? " (jenis kelamin belum diisi)" : ""}
                  </option>
                );
              })}
          </select>
        </Field>
      ))}
      {short && (
        <p className="text-xs text-amber-800">
          Belum ada pemain yang cocok di skuad ini. Lengkapi jenis kelamin atau
          pemainnya di tab Pendaftaran & tim.
        </p>
      )}
    </fieldset>
  );
}

/** Shown on a rubber's page: its tie, how that stands, and a way back. */
export function RubberTieBanner({
  tie,
  rubber,
  teamName,
  tournamentId,
}: {
  tie: AdminMatchDetail;
  rubber: AdminMatchDetail;
  teamName: (id: string | null) => string;
  tournamentId: string | null;
}) {
  return (
    <Card>
      <CardContent className="space-y-2 pt-6 text-sm">
        <Link
          href={`/admin/matches/${tie.id}${tournamentId ? `?tournamentId=${encodeURIComponent(tournamentId)}` : ""}`}
          className="inline-flex items-center gap-1 font-semibold text-brand-800 hover:underline"
        >
          <ArrowLeft className="size-4" />
          Pertandingan beregu · {tie.roundLabel}
        </Link>
        <p>
          Skor partai{" "}
          <span className="font-mono font-semibold">
            {tie.homeRubbersWon}–{tie.awayRubbersWon}
          </span>
          {tie.winnerTeamId ? (
            <> · Pemenang beregu: {teamName(tie.winnerTeamId)}</>
          ) : null}
        </p>
        <p className="text-xs text-slate-500">
          {rubberStatus(rubber, tie).hint ??
            "Jadwal dan lapangan partai ini mengikuti pertandingan beregunya."}
        </p>
      </CardContent>
    </Card>
  );
}
