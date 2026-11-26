"use client";

import type { AutoSchedulePlan, AutoScheduleTournamentRequest } from "@tournament/contracts";
import { ArrowDown, ArrowUp, CalendarCog, ChevronDown, Eye, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { errorMessage, Feedback } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { cn } from "@/lib/utils";

const pad = (value: number) => String(value).padStart(2, "0");

interface Session {
  key: number;
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm, local wall time like every schedule field in the admin. */
  start: string;
  end: string;
  /** Categories playing in this session; null means every chosen category. */
  categories: string[] | null;
  /** Knockout rounds kept out of this session, counted from the final (0 = none). */
  holdBack: number;
}

const isoDate = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const nextDate = (date: string) => {
  const value = new Date(`${date}T12:00`);
  value.setDate(value.getDate() + 1);
  return isoDate(value);
};
let sessionKey = 0;

/** One 08:00–22:00 session per tournament day (at most 14), or tomorrow alone. */
function defaultSessions(startDate: string | null, endDate: string | null): Session[] {
  const sessions: Session[] = [];
  let date = startDate ?? isoDate(new Date(Date.now() + 86_400_000));
  while (sessions.length < 14) {
    sessions.push({ key: sessionKey++, date, start: "08:00", end: "22:00", categories: null, holdBack: 0 });
    if (!endDate || date >= endDate) break;
    date = nextDate(date);
  }
  return sessions;
}

const sessionStart = (session: Session) => new Date(`${session.date}T${session.start}`);
/** An end time earlier than the start (e.g. 18:00–00:00) runs past midnight into the next day. */
const sessionEnd = (session: Session) => {
  const end = new Date(`${session.date}T${session.end}`);
  if (!Number.isNaN(end.getTime()) && end.getTime() < sessionStart(session).getTime()) end.setDate(end.getDate() + 1);
  return end;
};

const clock = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("id-ID", {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

/**
 * Schedules many matches at once: the organiser picks categories (in priority order),
 * courts and a start time, previews the plan, then saves it. Times are the browser's
 * local wall time, like every other schedule field in the admin.
 */
export function AutoSchedulePanel({
  tournamentId,
  onSaved,
}: {
  tournamentId: string;
  onSaved: () => void;
}) {
  const { api } = useAuth();
  const [open, setOpen] = useState(false);
  const setup = useAdminResource(async () => {
    if (!open) return null;
    const [tournament, categories, courts] = await Promise.all([
      adminApi.tournaments.get(api, tournamentId),
      adminApi.categories.list(api, tournamentId),
      adminApi.courts.list(api, tournamentId),
    ]);
    return { tournament, categories: categories.data, courts: courts.data };
  }, [api, tournamentId, open]);

  return (
    <Card className="mb-5 overflow-hidden rounded-3xl shadow-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-4 p-5 text-left sm:p-6"
      >
        <span className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
            <CalendarCog aria-hidden="true" className="size-5" />
          </span>
          <span>
            <span className="block text-lg font-semibold text-slate-900">Jadwalkan otomatis</span>
            <span className="mt-1 block text-xs leading-relaxed text-slate-500">
              Atur jam dan lapangan semua pertandingan sekaligus. Bisa dilihat dulu sebelum disimpan.
            </span>
          </span>
        </span>
        <ChevronDown aria-hidden="true" className={`size-5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <CardContent className="border-t border-slate-100 p-5 sm:p-6">
          {!setup.data ? (
            setup.error ? (
              <ErrorState description={errorMessage(setup.error)} />
            ) : (
              <LoadingState label="Memuat kategori dan lapangan…" />
            )
          ) : (
            <ScheduleForm
              tournamentId={tournamentId}
              {...setup.data}
              onSaved={() => {
                onSaved();
              }}
            />
          )}
        </CardContent>
      ) : null}
    </Card>
  );
}

type SetupData = {
  tournament: { matchDurationMinutes: number; startDate: string | null; endDate: string | null };
  categories: { id: string; name: string }[];
  courts: { id: string; name: string; status: string }[];
};

function ScheduleForm({
  tournamentId,
  tournament,
  categories,
  courts,
  onSaved,
}: SetupData & { tournamentId: string; onSaved: () => void }) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const [order, setOrder] = useState(() => categories.map((category) => category.id));
  const [picked, setPicked] = useState(() => new Set(categories.map((category) => category.id)));
  const [courtIds, setCourtIds] = useState(() =>
    new Set(courts.filter((court) => court.status !== "UNAVAILABLE").map((court) => court.id)),
  );
  const [sessions, setSessions] = useState(() => defaultSessions(tournament.startDate, tournament.endDate));
  const [duration, setDuration] = useState(String(tournament.matchDurationMinutes));
  const [buffer, setBuffer] = useState("5");
  const [restSlots, setRestSlots] = useState("1");
  const [mode, setMode] = useState<"SEQUENTIAL" | "INTERLEAVED">("SEQUENTIAL");
  const [scope, setScope] = useState<"ALL_OPEN" | "UNSCHEDULED">("ALL_OPEN");
  const [plan, setPlan] = useState<AutoSchedulePlan | null>(null);

  const names = new Map(categories.map((category) => [category.id, category.name]));
  const courtNames = new Map(courts.map((court) => [court.id, court.name]));
  // Any change makes the shown preview stale.
  const edit = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPlan(null);
  };

  function move(id: string, by: -1 | 1) {
    setOrder((current) => {
      const index = current.indexOf(id);
      const target = index + by;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
    setPlan(null);
  }

  function toggle<T>(set: Set<T>, value: T): Set<T> {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  }

  function updateSession(key: number, patch: Partial<Session>) {
    setSessions((current) => current.map((session) => (session.key === key ? { ...session, ...patch } : session)));
    setPlan(null);
  }
  function addDay() {
    setSessions((current) => {
      const last = current.at(-1);
      return [...current, last ? { ...last, key: sessionKey++, date: nextDate(last.date) } : defaultSessions(null, null)[0]!];
    });
    setPlan(null);
  }
  function removeSession(key: number) {
    setSessions((current) => current.filter((session) => session.key !== key));
    setPlan(null);
  }
  /** Turns one category on or off for a session; "all" is kept as null. */
  function toggleSessionCategory(session: Session, categoryId: string) {
    const chosen = order.filter((id) => picked.has(id));
    const current = session.categories ?? chosen;
    const next = current.includes(categoryId) ? current.filter((id) => id !== categoryId) : [...current, categoryId];
    updateSession(session.key, { categories: chosen.every((id) => next.includes(id)) ? null : next });
  }
  const playsIn = (session: Session, categoryId: string) => session.categories === null || session.categories.includes(categoryId);
  const chosenCategories = order.filter((id) => picked.has(id));
  // Sent in time order; a date listed twice is two sessions around a break.
  const ordered = [...sessions].sort((a, b) => sessionStart(a).getTime() - sessionStart(b).getTime());
  const sessionProblem = (() => {
    if (sessions.some((session) => !chosenCategories.some((id) => playsIn(session, id))))
      return "Setiap hari main perlu minimal satu kategori. Hapus harinya jika tidak dipakai.";
    const homeless = chosenCategories.filter((id) => !sessions.some((session) => playsIn(session, id)));
    if (homeless.length > 0)
      return `Kategori ${homeless.map((id) => names.get(id)).join(", ")} belum dipasang di hari main mana pun.`;
    for (const [index, session] of ordered.entries()) {
      const start = sessionStart(session).getTime();
      const end = sessionEnd(session).getTime();
      if (Number.isNaN(start) || Number.isNaN(end)) return "Lengkapi tanggal dan jam setiap hari main.";
      if (end - start < Math.max(5, Number(duration) || 0) * 60_000)
        return "Jam main setiap hari harus cukup untuk minimal satu pertandingan.";
      const previous = ordered[index - 1];
      if (previous && start < sessionEnd(previous).getTime()) return "Ada hari main yang jamnya tumpang tindih.";
    }
    return null;
  })();

  const body = (): AutoScheduleTournamentRequest => ({
    categoryIds: order.filter((id) => picked.has(id)),
    courtIds: courts.filter((court) => courtIds.has(court.id)).map((court) => court.id),
    sessions: ordered.map((session) => ({
      startAt: sessionStart(session).toISOString(),
      endAt: sessionEnd(session).toISOString(),
      ...(session.categories === null
        ? {}
        : { categoryIds: chosenCategories.filter((id) => session.categories!.includes(id)) }),
      ...(session.holdBack > 0 ? { holdBackFinalRounds: session.holdBack } : {}),
    })),
    matchDurationMinutes: Number(duration),
    bufferMinutes: Number(buffer || 0),
    restSlots: Number(restSlots),
    mode,
    scope,
  });

  const problem =
    picked.size === 0
      ? "Pilih minimal satu kategori."
      : courtIds.size === 0
        ? "Pilih minimal satu lapangan."
        : sessions.length === 0
          ? "Tambahkan minimal satu hari main."
          :!(Number(duration) >= 5 && Number(duration) <= 240)
            ? "Durasi pertandingan 5–240 menit."
            : !(Number(buffer || 0) >= 0 && Number(buffer || 0) <= 120)
              ? "Jeda antar pertandingan 0–120 menit."
              : sessionProblem;

  async function preview() {
    const result = await mutation.run(() => adminApi.matches.autoScheduleTournament(api, tournamentId, body(), false), "");
    if (result) setPlan(result);
  }

  async function save() {
    const result = await mutation.run(
      () => adminApi.matches.autoScheduleTournament(api, tournamentId, body(), true),
      `${plan?.assignments.length ?? 0} pertandingan dijadwalkan.`,
    );
    if (result) {
      setPlan(null);
      onSaved();
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-800">Kategori dan urutannya</legend>
          <p className="text-xs text-slate-500">Kategori teratas mendapat jam paling awal.</p>
          <ul className="space-y-2">
            {order.map((id, index) => (
              <li key={id} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                <label className="flex min-h-10 flex-1 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-brand-600"
                    checked={picked.has(id)}
                    onChange={() => edit(setPicked)(toggle(picked, id))}
                  />
                  {names.get(id)}
                </label>
                <Button type="button" variant="ghost" size="sm" aria-label={`Naikkan ${names.get(id)}`} disabled={index === 0} onClick={() => move(id, -1)}>
                  <ArrowUp className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Turunkan ${names.get(id)}`} disabled={index === order.length - 1} onClick={() => move(id, 1)}>
                  <ArrowDown className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-800">Lapangan yang dipakai</legend>
          {courts.length === 0 ? (
            <p className="text-sm text-amber-800">Belum ada lapangan. Tambahkan dulu di halaman Lapangan.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {courts.map((court) => (
                <label key={court.id} className="flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-brand-600"
                    disabled={court.status === "UNAVAILABLE"}
                    checked={courtIds.has(court.id)}
                    onChange={() => edit(setCourtIds)(toggle(courtIds, court.id))}
                  />
                  {court.name}
                  {court.status === "UNAVAILABLE" ? <span className="text-xs text-slate-400">(ditutup)</span> : null}
                </label>
              ))}
            </div>
          )}
        </fieldset>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-800">Hari &amp; jam main</legend>
        <p className="text-xs leading-relaxed text-slate-500">
          Atur jam mulai dan selesai tiap hari, dan kategori yang main hari itu (ketuk untuk menyalakan atau
          mematikan; contoh: E di hari 1, D di hari 2). Pertandingan yang tidak muat pindah ke hari berikutnya
          yang memuat kategorinya. Untuk istirahat siang, isi tanggal yang sama dua kali (misalnya 08:00–12:00
          dan 13:00–22:00).
        </p>
        <ul className="space-y-2">
          {sessions.map((session, index) => (
            <li
              key={session.key}
              className="grid grid-cols-[1fr_auto] items-end gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
            >
              <label className="col-span-2 space-y-1 text-xs text-slate-600 sm:col-span-1">
                <span>Hari {index + 1} · tanggal</span>
                <Input type="date" value={session.date} onChange={(event) => updateSession(session.key, { date: event.target.value })} />
              </label>
              <label className="space-y-1 text-xs text-slate-600">
                <span>Mulai</span>
                <Input type="time" value={session.start} onChange={(event) => updateSession(session.key, { start: event.target.value })} />
              </label>
              <label className="space-y-1 text-xs text-slate-600">
                <span>Selesai</span>
                <Input type="time" value={session.end} onChange={(event) => updateSession(session.key, { end: event.target.value })} />
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Hapus hari ${index + 1}`}
                disabled={sessions.length === 1}
                onClick={() => removeSession(session.key)}
                className="min-h-10"
              >
                <Trash2 className="size-4" />
              </Button>
              {chosenCategories.length > 1 ? (
                <div className="col-span-full flex flex-wrap items-center gap-1.5 pt-1" role="group" aria-label={`Kategori hari ${index + 1}`}>
                  <span className="mr-1 text-xs text-slate-500">
                    Kategori{session.categories === null ? " (semua)" : ""}:
                  </span>
                  {chosenCategories.map((id) => {
                    const on = playsIn(session, id);
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleSessionCategory(session, id)}
                        className={cn(
                          "min-h-8 rounded-full border px-3 text-xs",
                          on ? "border-brand-500 bg-brand-600 font-semibold text-white" : "border-slate-200 bg-white text-slate-500",
                        )}
                      >
                        {names.get(id)}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <label className="col-span-full flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span>Babak gugur hari ini:</span>
                <select
                  className={cn(selectClassName, "w-auto min-w-56")}
                  aria-label={`Babak gugur hari ${index + 1}`}
                  value={session.holdBack}
                  onChange={(event) => updateSession(session.key, { holdBack: Number(event.target.value) })}
                >
                  <option value={0}>Semua babak</option>
                  <option value={1}>Tanpa final</option>
                  <option value={2}>Tanpa semifinal &amp; final</option>
                  <option value={3}>Tanpa perempat final, semifinal &amp; final</option>
                </select>
              </label>
            </li>
          ))}
        </ul>
        <Button type="button" variant="outline" size="sm" onClick={addDay}>
          <Plus className="size-4" />
          Tambah hari
        </Button>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Durasi 1 pertandingan (menit)" hint="Juga dipakai untuk cek bentrok.">
          <Input type="number" min={5} max={240} value={duration} onChange={(event) => edit(setDuration)(event.target.value)} />
        </Field>
        <Field label="Jeda antar pertandingan (menit)" hint="Waktu ganti pemain di lapangan.">
          <Input type="number" min={0} max={120} value={buffer} onChange={(event) => edit(setBuffer)(event.target.value)} />
        </Field>
        <Field label="Istirahat pemain">
          <select className={selectClassName} value={restSlots} onChange={(event) => edit(setRestSlots)(event.target.value)}>
            <option value="0">Boleh langsung main lagi</option>
            <option value="1">Minimal 1 giliran istirahat</option>
            <option value="2">Minimal 2 giliran istirahat</option>
          </select>
        </Field>
        <Field label="Antar kategori">
          <select className={selectClassName} value={mode} onChange={(event) => edit(setMode)(event.target.value as typeof mode)}>
            <option value="SEQUENTIAL">Berurutan — kategori atas dulu</option>
            <option value="INTERLEAVED">Bergantian — semua kategori jalan bersama</option>
          </select>
        </Field>
        <Field label="Pertandingan yang diatur">
          <select className={selectClassName} value={scope} onChange={(event) => edit(setScope)(event.target.value as typeof scope)}>
            <option value="ALL_OPEN">Semua yang belum dimulai (jadwal lama ditimpa)</option>
            <option value="UNSCHEDULED">Hanya yang belum punya jadwal</option>
          </select>
        </Field>
      </div>

      <p className="text-xs leading-relaxed text-slate-500">
        Pertandingan yang sedang atau sudah dimainkan tidak diubah. Satu tim tidak akan dijadwalkan di dua lapangan
        sekaligus, pemain yang ikut dua kategori juga dijaga, dan babak gugur menunggu babak sebelumnya selesai.
      </p>

      <Feedback error={problem ?? mutation.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={mutation.pending || problem !== null} onClick={() => void preview()}>
          <Eye className="size-4" />
          {mutation.pending && !plan ? "Menghitung…" : "Lihat pratinjau"}
        </Button>
      </div>

      {plan ? (
        <div className="space-y-4 rounded-2xl border border-brand-200 bg-brand-50/50 p-4">
          {plan.assignments.length === 0 ? (
            <p className="text-sm text-slate-700">Tidak ada pertandingan yang perlu dijadwalkan di kategori ini.</p>
          ) : (
            <>
              <div>
                <p className="text-sm font-semibold text-brand-900">
                  {plan.assignments.length} pertandingan · selesai sekitar {clock(plan.endsAt)}
                </p>
                <ul className="mt-2 space-y-1 text-sm text-slate-700">
                  {plan.categories.map((item) => (
                    <li key={item.categoryId}>
                      <span className="font-medium">{names.get(item.categoryId)}</span>: {item.matchCount} partai,{" "}
                      {clock(item.firstAt)} – {clock(item.lastAt)}
                    </li>
                  ))}
                </ul>
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer font-medium text-brand-800">Lihat rincian per pertandingan</summary>
                <ol className="mt-2 max-h-72 space-y-1 overflow-y-auto rounded-xl bg-white p-3 text-xs tabular-nums text-slate-700">
                  {[...plan.assignments]
                    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || (courtNames.get(a.courtId) ?? "").localeCompare(courtNames.get(b.courtId) ?? ""))
                    .map((item) => (
                      <li key={item.matchId}>
                        {clock(item.scheduledAt)} · {courtNames.get(item.courtId)} · {names.get(item.categoryId)} #{item.matchNumber}
                      </li>
                    ))}
                </ol>
              </details>
              <ConfirmAction
                label="Simpan jadwal"
                title={`Jadwalkan ${plan.assignments.length} pertandingan?`}
                description={
                  scope === "ALL_OPEN"
                    ? "Jam dan lapangan pertandingan yang belum dimulai di kategori terpilih akan diganti sesuai pratinjau ini."
                    : "Pertandingan yang belum punya jadwal akan diberi jam dan lapangan sesuai pratinjau ini."
                }
                pending={mutation.pending}
                onConfirm={save}
              />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
