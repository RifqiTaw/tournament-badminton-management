"use client";

import type { ScheduleBoard, ScheduleBoardFixture, ScheduleRunSummary, SchedulingSettings } from "@tournament/contracts";
import { AlertTriangle, CalendarClock, Lock, LockOpen, PencilLine, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Feedback } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import { formatDateTime } from "@/lib/schedule-time";

import { MATCH_STATUS_LABEL, plannerErrorMessage, RUN_STATUS_LABEL, usePlannerMutation } from "./planner-support";
import { RunsPanel } from "./runs-panel";
import { ScheduleGrid, type GridItem } from "./schedule-grid";
import { SettingsPanel } from "./settings-panel";

interface PlannerData {
  board: ScheduleBoard;
  settings: SchedulingSettings;
  runs: ScheduleRunSummary[];
}

/**
 * Loads the planner and keeps it fresh without flashing: the first load shows a
 * skeleton, later reloads (realtime events, window focus, after a write) swap the data
 * in place. Realtime is a hint, not a guarantee, so focus and every write reload too.
 */
function usePlannerData(tournamentId: string) {
  const { api } = useAuth();
  const [data, setData] = useState<PlannerData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [version, setVersion] = useState(0);
  const inFlight = useRef<Promise<void> | null>(null);

  const refresh = useCallback(async () => {
    if (inFlight.current !== null) return inFlight.current;
    const task = (async () => {
      try {
        const [board, settings, runs] = await Promise.all([
          adminApi.scheduling.board(api, tournamentId),
          adminApi.scheduling.settings(api, tournamentId),
          adminApi.scheduling.runs(api, tournamentId).then((result) => result.data),
        ]);
        setData({ board, settings, runs });
        setError(null);
        setVersion((value) => value + 1);
      } catch (cause) {
        setError(cause);
      } finally {
        inFlight.current = null;
      }
    })();
    inFlight.current = task;
    return task;
  }, [api, tournamentId]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
  return { data, error, refresh, version };
}

export function PlannerView({ tournamentId }: { tournamentId: string }) {
  const { data, error, refresh, version } = usePlannerData(tournamentId);
  const [tab, setTab] = useState("board");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedFixture, setSelectedFixture] = useState<string | null>(null);
  // The revision this admin last saw settle; a jump past it is someone else's change.
  const seen = useRef<number | null>(null);
  const [externalChange, setExternalChange] = useState<{ from: number; to: number } | null>(null);
  const ownWrite = useRef(false);

  const reloadAfterOwnWrite = useCallback(async () => {
    ownWrite.current = true;
    await refresh();
  }, [refresh]);

  useEffect(() => {
    if (data === null) return;
    const revision = data.board.scheduleRevision;
    if (seen.current !== null && revision > seen.current && !ownWrite.current) setExternalChange({ from: seen.current, to: revision });
    seen.current = revision;
    ownWrite.current = false;
  }, [data]);

  useRealtimeInvalidation({ scope: "TOURNAMENT", id: tournamentId }, () => { void refresh(); });

  if (data === null && error !== null) return <ErrorState description={plannerErrorMessage(error)} />;
  if (data === null) return <LoadingState label="Memuat perencana jadwal…" />;
  const { board, settings, runs } = data;
  const fixture = board.fixtures.find((entry) => entry.matchId === selectedFixture) ?? null;

  return (
    <>
      <PageHeading
        eyebrow={board.tournamentName}
        title="Perencana jadwal"
        description={`Atur sesi dan lapangan, buat rencana otomatis, tinjau, lalu terapkan. Semua waktu dalam zona turnamen (${board.timezone}).`}
      />
      {externalChange !== null && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle aria-hidden="true" className="size-4" />
          Jadwal diubah di tempat lain (revisi {externalChange.from} → {externalChange.to}). Data sudah dimuat ulang; rencana yang dibuat sebelumnya bisa jadi usang.
          <Button size="sm" variant="outline" onClick={() => setExternalChange(null)}>Mengerti</Button>
        </div>
      )}
      {error !== null && <div className="mb-4"><Feedback error={`Gagal memuat ulang: ${plannerErrorMessage(error)}`} /></div>}
      <Overview board={board} settings={settings} runs={runs} onRefresh={() => void refresh()} />
      <Tabs value={tab} onValueChange={setTab} className="mt-5">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="board">Papan jadwal</TabsTrigger>
          <TabsTrigger value="settings">Pengaturan</TabsTrigger>
          <TabsTrigger value="runs">Rencana otomatis</TabsTrigger>
        </TabsList>
        <TabsContent value="board">
          <BoardTab board={board} settings={settings} onSelect={setSelectedFixture} />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsPanel tournamentId={tournamentId} settings={settings} board={board} refresh={reloadAfterOwnWrite} />
        </TabsContent>
        <TabsContent value="runs">
          <RunsPanel tournamentId={tournamentId} board={board} settings={settings} runs={runs} refresh={reloadAfterOwnWrite} version={version} selectedRunId={selectedRunId} onSelectRun={setSelectedRunId} />
        </TabsContent>
      </Tabs>
      <FixtureDialog fixture={fixture} board={board} onClose={() => setSelectedFixture(null)} refresh={reloadAfterOwnWrite} />
    </>
  );
}

function isOpen(fixture: ScheduleBoardFixture) {
  return fixture.status === "SCHEDULED" || fixture.status === "READY" || fixture.status === "IN_PROGRESS";
}

function Overview({ board, settings, runs, onRefresh }: { board: ScheduleBoard; settings: SchedulingSettings; runs: readonly ScheduleRunSummary[]; onRefresh: () => void }) {
  const open = board.fixtures.filter(isOpen);
  const scheduled = open.filter((fixture) => fixture.courtId !== null && fixture.scheduledAt !== null).length;
  const now = Date.now();
  const activeSessions = settings.sessions.filter((session) => Date.parse(session.endsAt) > now).length;
  const latest = runs[0] ?? null;
  const stats: Array<[string, string]> = [
    ["Revisi jadwal", String(board.scheduleRevision)],
    ["Terjadwal", `${scheduled} dari ${open.length}`],
    ["Belum terjadwal", String(open.length - scheduled)],
    ["Lapangan tersedia", `${board.courts.filter((court) => court.status !== "UNAVAILABLE").length} dari ${board.courts.length}`],
    ["Sesi aktif", String(activeSessions)],
    ["Jadwal dikunci", String(board.fixtures.filter((fixture) => fixture.scheduleLockedAt !== null).length)],
  ];
  return (
    <section aria-label="Ringkasan jadwal" className="space-y-3">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
        <CalendarClock aria-hidden="true" className="size-4" />
        {latest === null ? "Belum ada rencana otomatis." : <>Rencana terbaru: <Badge>{RUN_STATUS_LABEL[latest.status]}</Badge>{latest.status === "DRAFT" && (latest.current ? " masih terkini" : " sudah usang")} · dibuat {formatDateTime(latest.createdAt, board.timezone)}</>}
        <Button className="ml-auto" size="sm" variant="outline" onClick={onRefresh}><RefreshCw aria-hidden="true" className="size-4" />Muat ulang</Button>
      </div>
    </section>
  );
}

function teamsOf(fixture: ScheduleBoardFixture) {
  if (fixture.homeLabel === null && fixture.awayLabel === null) return "Peserta belum ditentukan";
  return `${fixture.homeLabel ?? "Belum ditentukan"} vs ${fixture.awayLabel ?? "Belum ditentukan"}`;
}

function BoardTab({ board, settings, onSelect }: { board: ScheduleBoard; settings: SchedulingSettings; onSelect: (id: string) => void }) {
  const items = useMemo<GridItem[]>(() => board.fixtures.flatMap((fixture) => (fixture.courtId === null || fixture.scheduledAt === null ? [] : [{
    id: fixture.matchId,
    courtId: fixture.courtId,
    start: fixture.scheduledAt,
    durationMinutes: fixture.durationMinutes,
    title: `#${fixture.matchNumber} · ${fixture.categoryCode}`,
    detail: `${fixture.roundLabel} · ${teamsOf(fixture)}`,
    locked: fixture.scheduleLockedAt !== null,
    tone: isOpen(fixture) ? "current" : "muted",
    ...(fixture.status === "SCHEDULED" ? {} : { badge: MATCH_STATUS_LABEL[fixture.status] }),
    ...(fixture.kind === "TIE" ? { note: `beregu, ${fixture.rubbers} partai berurutan` } : {}),
  }])), [board.fixtures]);
  const unscheduled = board.fixtures.filter((fixture) => isOpen(fixture) && (fixture.courtId === null || fixture.scheduledAt === null));
  return (
    <div className="space-y-5">
      <ScheduleGrid
        label="Papan jadwal saat ini"
        courts={board.courts.map((court) => ({ id: court.id, name: court.name, unavailable: court.status === "UNAVAILABLE" }))}
        items={items}
        windows={settings.sessions.map((session) => ({ startsAt: session.startsAt, endsAt: session.endsAt, label: session.label }))}
        timeZone={board.timezone}
        onSelect={onSelect}
      />
      <Card>
        <CardHeader><CardTitle>Belum terjadwal ({unscheduled.length})</CardTitle></CardHeader>
        <CardContent>
          {unscheduled.length === 0 ? (
            <p className="text-sm text-slate-600">Semua pertandingan yang belum selesai sudah punya lapangan dan jam.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Pertandingan belum terjadwal">
              {unscheduled.map((fixture) => (
                <li key={fixture.matchId}>
                  <button type="button" className="w-full rounded-lg border border-slate-200 p-3 text-left text-sm hover:border-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600" onClick={() => onSelect(fixture.matchId)}>
                    <span className="font-semibold">#{fixture.matchNumber} · {fixture.categoryCode}</span>
                    <span className="block text-xs text-slate-600">{fixture.roundLabel} · {teamsOf(fixture)} · {fixture.durationMinutes} menit</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** One fixture: where it is, why it can or cannot move, its lock, and the manual editor. */
function FixtureDialog({ fixture, board, onClose, refresh }: { fixture: ScheduleBoardFixture | null; board: ScheduleBoard; onClose: () => void; refresh: () => Promise<void> }) {
  const { api } = useAuth();
  const mutation = usePlannerMutation(refresh);
  const courtName = new Map(board.courts.map((court) => [court.id, court.name]));
  if (fixture === null) return null;
  const locked = fixture.scheduleLockedAt !== null;
  const immutable = fixture.status === "IN_PROGRESS" || fixture.status === "COMPLETED" || fixture.status === "CANCELLED";
  const end = fixture.scheduledAt === null ? null : new Date(Date.parse(fixture.scheduledAt) + fixture.durationMinutes * 60_000).toISOString();

  async function toggleLock() {
    if (fixture === null) return;
    const result = await mutation.run(
      () => (locked ? adminApi.scheduling.unlock(api, fixture.matchId, board.scheduleRevision) : adminApi.scheduling.lock(api, fixture.matchId, board.scheduleRevision)),
      locked ? "Kunci jadwal dibuka." : "Jadwal dikunci.",
    );
    if (result) await refresh();
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) { mutation.clear(); onClose(); } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>#{fixture.matchNumber} · {fixture.categoryCode} · {fixture.roundLabel}</DialogTitle>
          <DialogDescription>{teamsOf(fixture)}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-slate-500">Status</dt><dd>{MATCH_STATUS_LABEL[fixture.status]}</dd>
          <dt className="text-slate-500">Lapangan</dt><dd>{fixture.courtId === null ? "Belum ada" : courtName.get(fixture.courtId) ?? "Lapangan"}</dd>
          <dt className="text-slate-500">Waktu</dt><dd>{fixture.scheduledAt === null || end === null ? "Belum ada" : `${formatDateTime(fixture.scheduledAt, board.timezone)} – ${formatDateTime(end, board.timezone).split(" ").pop()}`}</dd>
          <dt className="text-slate-500">Durasi</dt><dd>{fixture.durationMinutes} menit{fixture.kind === "TIE" ? ` (${fixture.rubbers} partai)` : ""}{fixture.durationCaptured ? "" : " (perkiraan)"}</dd>
          <dt className="text-slate-500">Kunci</dt><dd>{locked ? `Dikunci sejak ${formatDateTime(fixture.scheduleLockedAt!, board.timezone)}` : "Tidak dikunci"}</dd>
        </dl>
        {immutable && (
          <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
            {fixture.status === "IN_PROGRESS" ? "Pertandingan sedang berlangsung: jadwalnya tidak bisa dipindah atau dikunci." : "Pertandingan sudah selesai atau dibatalkan: jadwalnya adalah catatan dan tidak bisa diubah."}
          </p>
        )}
        {!immutable && !locked && !fixture.lockable && <p className="text-sm text-slate-600">Jadwal hanya bisa dikunci setelah pertandingan punya lapangan dan jam.</p>}
        {locked && <p className="text-sm text-slate-600">Selama dikunci, jadwal ini tidak dipindah oleh penjadwalan manual, otomatis, maupun rencana.</p>}
        <Feedback error={mutation.error} />
        <DialogFooter className="flex-wrap gap-2">
          {(locked || fixture.lockable) && !immutable && (
            <Button variant="outline" disabled={mutation.pending} onClick={() => void toggleLock()}>
              {locked ? <LockOpen aria-hidden="true" className="size-4" /> : <Lock aria-hidden="true" className="size-4" />}
              {mutation.pending ? "Memproses…" : locked ? "Buka kunci jadwal" : "Kunci jadwal"}
            </Button>
          )}
          {fixture.movable && (
            <Button asChild variant="outline"><Link href={`/admin/matches/${fixture.matchId}`}><PencilLine aria-hidden="true" className="size-4" />Ubah jadwal manual</Link></Button>
          )}
          <DialogClose asChild><Button>Tutup</Button></DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
