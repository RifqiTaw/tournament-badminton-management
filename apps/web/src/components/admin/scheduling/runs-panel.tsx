"use client";

import {
  generatedScheduleRunMetricsSchema,
  generateScheduleRunRequestSchema,
  type GenerateScheduleRunRequest,
  type ScheduleBoard,
  type ScheduleRunFixtureClassification,
  type ScheduleRunPreview,
  type ScheduleRunSummary,
  type ScheduleRunValidation,
  type SchedulingSettings,
} from "@tournament/contracts";
import { AlertTriangle, CheckCircle2, Info, LoaderCircle, RefreshCw, ShieldAlert, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Feedback } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { useAuth } from "@/components/auth/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { adminApi } from "@/lib/api/admin";
import { formatDateTime, zonedLocalToIso } from "@/lib/schedule-time";
import { cn } from "@/lib/utils";

import { CLASSIFICATION_LABEL, errorCode, plannerErrorMessage, RUN_STATUS_LABEL, STALE_CODES, usePlannerMutation } from "./planner-support";
import { ScheduleGrid, type GridItem } from "./schedule-grid";

/** The solver's defaults (ADR-025); only weights the admin changes are sent. */
const DEFAULT_WEIGHTS = { makespan: 10, participantWait: 1, resourceIdle: 1, utilizationImbalance: 1 } as const;
type WeightKey = keyof typeof DEFAULT_WEIGHTS;
const WEIGHT_TEXT: Record<WeightKey, { label: string; hint: string }> = {
  makespan: { label: "Bobot selesai lebih awal", hint: "Lebih tinggi: turnamen selesai lebih cepat, meski pemain bisa menunggu lebih lama." },
  participantWait: { label: "Bobot waktu tunggu pemain", hint: "Lebih tinggi: pertandingan seorang pemain dirapatkan (tidak pernah di bawah istirahat minimal)." },
  resourceIdle: { label: "Bobot lapangan menganggur", hint: "Lebih tinggi: celah kosong di lapangan dikurangi." },
  utilizationImbalance: { label: "Bobot pemerataan lapangan", hint: "Lebih tinggi: beban antar-lapangan lebih merata." },
};
const CLASSIFICATIONS: ScheduleRunFixtureClassification[] = ["NEWLY_SCHEDULED", "RESCHEDULED", "UNCHANGED", "PRESERVED_LOCKED", "UNSCHEDULED", "CONFLICTED"];
const CLASSIFICATION_TONE: Record<ScheduleRunFixtureClassification, string> = {
  NEWLY_SCHEDULED: "bg-sky-100 text-sky-900",
  RESCHEDULED: "bg-amber-100 text-amber-900",
  UNCHANGED: "bg-slate-100 text-slate-700",
  PRESERVED_LOCKED: "bg-slate-800 text-white",
  UNSCHEDULED: "bg-orange-100 text-orange-900",
  CONFLICTED: "bg-red-100 text-red-900",
};

/** The request that would plan the same way again (now, from today's inputs). */
export function regenerateBody(run: ScheduleRunSummary): GenerateScheduleRunRequest {
  const parameters = run.parameters as {
    scope?: { categoryIds?: string[] | null; courtIds?: string[] | null; keepExistingBookings?: boolean; endAt?: string | null };
    options?: { budget?: { maxIterations?: number }; weights?: Record<string, number>; provisionalParticipants?: "AVOID" | "IGNORE" };
  };
  const scope = parameters.scope ?? {};
  const options = parameters.options ?? {};
  const allowed = ["makespan", "resourceIdle", "participantWait", "utilizationImbalance", "lateness", "changedAssignments"];
  const weights = Object.fromEntries(Object.entries(options.weights ?? {}).filter(([key]) => allowed.includes(key)));
  return {
    seed: run.seed ?? 1,
    ...(scope.keepExistingBookings === true ? { keepExistingBookings: true } : {}),
    ...(scope.categoryIds ? { categoryIds: scope.categoryIds } : {}),
    ...(scope.courtIds ? { courtIds: scope.courtIds } : {}),
    ...(scope.endAt ? { endAt: scope.endAt } : {}),
    ...(options.budget?.maxIterations === undefined ? {} : { maxIterations: Math.min(3000, options.budget.maxIterations) }),
    ...(Object.keys(weights).length === 0 ? {} : { weights }),
    ...(options.provisionalParticipants === undefined ? {} : { provisionalParticipants: options.provisionalParticipants }),
  };
}

interface RunsProps {
  tournamentId: string;
  board: ScheduleBoard;
  settings: SchedulingSettings;
  runs: readonly ScheduleRunSummary[];
  refresh: () => Promise<void>;
  /** Moves whenever the planner reloads (realtime or after a write): previews refetch. */
  version: number;
  selectedRunId: string | null;
  onSelectRun: (id: string | null) => void;
}

export function RunsPanel(props: RunsProps) {
  const { api } = useAuth();
  const { tournamentId, refresh, onSelectRun } = props;
  const toast = useToast();
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);

  const generate = useCallback(async (body: GenerateScheduleRunRequest) => {
    if (generating) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const run = await adminApi.scheduling.generate(api, tournamentId, body);
      toast?.notify("success", "Rencana jadwal dibuat. Tinjau sebelum diterapkan.");
      await refresh();
      onSelectRun(run.id);
    } catch (cause) {
      setGenerateError(plannerErrorMessage(cause));
      if (STALE_CODES.has(errorCode(cause) ?? "")) await refresh();
    } finally {
      setGenerating(false);
    }
  }, [api, generating, onSelectRun, refresh, toast, tournamentId]);

  return (
    <div className="space-y-5">
      <GenerateForm {...props} generating={generating} error={generateError} onGenerate={generate} />
      <RunsList {...props} />
      {props.selectedRunId !== null && (
        <RunReview key={props.selectedRunId} {...props} runId={props.selectedRunId} onRegenerate={generate} generating={generating} />
      )}
    </div>
  );
}

function GenerateForm({ board, settings, generating, error, onGenerate }: RunsProps & { generating: boolean; error: string | null; onGenerate: (body: GenerateScheduleRunRequest) => Promise<void> }) {
  const zone = board.timezone;
  const [seed, setSeed] = useState("1");
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");
  const [keep, setKeep] = useState(false);
  const [iterations, setIterations] = useState("1500");
  const [provisional, setProvisional] = useState<"AVOID" | "IGNORE">("AVOID");
  const [weights, setWeights] = useState<Record<WeightKey, string>>({ makespan: "10", participantWait: "1", resourceIdle: "1", utilizationImbalance: "1" });
  const [invalid, setInvalid] = useState<string | null>(null);
  const noSessions = settings.sessions.length === 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setInvalid(null);
    const changedWeights = Object.fromEntries((Object.keys(DEFAULT_WEIGHTS) as WeightKey[]).filter((key) => Number(weights[key]) !== DEFAULT_WEIGHTS[key]).map((key) => [key, Number(weights[key])]));
    const start = startAt === "" ? undefined : zonedLocalToIso(startAt, zone);
    const end = endAt === "" ? undefined : zonedLocalToIso(endAt, zone);
    const parsed = generateScheduleRunRequestSchema.safeParse({
      seed: Number(seed),
      ...(start === undefined || start === null ? {} : { startAt: start }),
      ...(end === undefined || end === null ? {} : { endAt: end }),
      keepExistingBookings: keep,
      maxIterations: Number(iterations),
      provisionalParticipants: provisional,
      ...(Object.keys(changedWeights).length === 0 ? {} : { weights: changedWeights }),
      expectedScheduleRevision: board.scheduleRevision,
    });
    if (!parsed.success || start === null || end === null) {
      setInvalid("Periksa isian: seed bilangan bulat 0 atau lebih, anggaran 0–3000, bobot 0–1000, dan batas akhir setelah waktu mulai.");
      return;
    }
    if (noSessions && end === undefined) {
      setInvalid("Turnamen belum punya sesi: isi batas akhir perencanaan, atau tambahkan sesi di tab Pengaturan.");
      return;
    }
    await onGenerate(parsed.data);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Sparkles aria-hidden="true" className="size-5 text-brand-700" />Buat rencana jadwal</CardTitle>
        <CardDescription>
          Sistem menyusun rencana untuk semua pertandingan yang belum dimulai, mematuhi sesi, penutupan, istirahat, jeda, urutan babak gugur, dan jadwal yang dikunci. Rencana disimpan sebagai draf; jadwal yang terbit tidak berubah sampai rencana diterapkan. Hasilnya heuristik: baik, tetapi tidak dijamin optimal.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={submit} aria-busy={generating}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Mulai perencanaan" hint={`Kosong: mulai sekarang. Zona ${zone}.`}><Input type="datetime-local" value={startAt} onChange={(event) => setStartAt(event.target.value)} /></Field>
            <Field label="Batas akhir perencanaan" hint={noSessions ? "Wajib karena belum ada sesi." : "Kosong: sampai sesi terakhir."}><Input type="datetime-local" value={endAt} onChange={(event) => setEndAt(event.target.value)} /></Field>
            <Field label="Seed" hint="Seed dan data yang sama selalu menghasilkan rencana yang sama; ganti seed untuk alternatif."><Input type="number" min="0" step="1" value={seed} onChange={(event) => setSeed(event.target.value)} /></Field>
            <Field label="Anggaran optimasi (iterasi)" hint="0 = susunan awal saja. Lebih besar: lebih lama (maks. 3000), biasanya lebih rapi."><Input type="number" min="0" max="3000" step="100" value={iterations} onChange={(event) => setIterations(event.target.value)} /></Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
              <input type="checkbox" className="mt-1" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
              <span><span className="font-semibold">Pertahankan jadwal yang sudah ada</span><span className="block text-xs text-slate-600">Hanya pertandingan yang belum berjadwal yang direncanakan. Tanpa ini, jadwal yang tidak dikunci boleh disusun ulang.</span></span>
            </label>
            <Field label="Peserta babak gugur yang belum diketahui" hint="Hindari: calon pemenang dijauhkan dari jadwal lain bila memungkinkan; sisanya tetap jadi peringatan.">
              <select className={selectClassName} value={provisional} onChange={(event) => setProvisional(event.target.value as "AVOID" | "IGNORE")}>
                <option value="AVOID">Hindari kemungkinan bentrok (disarankan)</option>
                <option value="IGNORE">Hanya pemain yang sudah pasti</option>
              </select>
            </Field>
          </div>
          <details className="rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-semibold">Bobot kualitas (lanjutan)</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {(Object.keys(DEFAULT_WEIGHTS) as WeightKey[]).map((key) => (
                <Field key={key} label={WEIGHT_TEXT[key].label} hint={`${WEIGHT_TEXT[key].hint} Bawaan ${DEFAULT_WEIGHTS[key]}.`}>
                  <Input type="number" min="0" max="1000" step="0.5" value={weights[key]} onChange={(event) => setWeights({ ...weights, [key]: event.target.value })} />
                </Field>
              ))}
            </div>
          </details>
          <Feedback error={invalid ?? error} />
          <Button disabled={generating}>
            {generating ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <Sparkles aria-hidden="true" className="size-4" />}
            {generating ? "Membuat rencana…" : "Buat rencana"}
          </Button>
          {generating && <p role="status" className="text-sm text-slate-600">Menyusun dan mengoptimalkan jadwal; biasanya selesai dalam beberapa detik.</p>}
        </form>
      </CardContent>
    </Card>
  );
}

function RunsList({ runs, board, selectedRunId, onSelectRun }: RunsProps) {
  if (runs.length === 0) return <EmptyState title="Belum ada rencana jadwal" description="Buat rencana di atas untuk melihat usulan jadwalnya di sini." />;
  return (
    <Card>
      <CardHeader><CardTitle>Rencana jadwal</CardTitle></CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-slate-500"><tr><th scope="col" className="py-2 pr-3">Dibuat</th><th scope="col" className="pr-3">Status</th><th scope="col" className="pr-3">Seed</th><th scope="col" className="pr-3">Data</th><th scope="col"><span className="sr-only">Aksi</span></th></tr></thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id} className={cn("border-t border-slate-100", run.id === selectedRunId && "bg-brand-50")}>
                <td className="py-2 pr-3">{formatDateTime(run.createdAt, board.timezone)}</td>
                <td className="pr-3"><Badge>{RUN_STATUS_LABEL[run.status]}</Badge></td>
                <td className="pr-3 tabular-nums">{run.seed ?? "-"}</td>
                <td className="pr-3">{run.status !== "DRAFT" ? "-" : run.current ? <span className="text-brand-800">Terkini</span> : <span className="text-amber-800">Usang</span>}</td>
                <td className="text-right"><Button size="sm" variant={run.id === selectedRunId ? "default" : "outline"} aria-pressed={run.id === selectedRunId} onClick={() => onSelectRun(run.id)}>Tinjau</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function RunReview({ runId, board, settings, version, refresh, onRegenerate, generating }: RunsProps & { runId: string; onRegenerate: (body: GenerateScheduleRunRequest) => Promise<void>; generating: boolean }) {
  const { api } = useAuth();
  const [preview, setPreview] = useState<ScheduleRunPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ScheduleRunFixtureClassification | "ALL">("ALL");
  const [validation, setValidation] = useState<ScheduleRunValidation | null>(null);
  const mutation = usePlannerMutation(refresh);

  const load = useCallback(async () => {
    try {
      setPreview(await adminApi.scheduling.preview(api, runId));
      setLoadError(null);
    } catch (cause) {
      setLoadError(plannerErrorMessage(cause));
    }
  }, [api, runId]);
  // Refetch whenever the planner reloads; any earlier validation answer is dropped then.
  useEffect(() => {
    setValidation(null);
    void load();
  }, [load, version]);

  const labels = useMemo(() => new Map(board.fixtures.map((fixture) => [fixture.matchId, fixture.homeLabel !== null || fixture.awayLabel !== null ? `${fixture.homeLabel ?? "Belum ditentukan"} vs ${fixture.awayLabel ?? "Belum ditentukan"}` : "Peserta belum ditentukan"])), [board.fixtures]);
  const courtName = useMemo(() => new Map(board.courts.map((court) => [court.id, court.name])), [board.courts]);

  if (loadError !== null && preview === null) return <Feedback error={loadError} />;
  if (preview === null) return <LoadingState label="Memuat rencana…" />;

  const metrics = generatedScheduleRunMetricsSchema.safeParse(preview.metrics);
  const shown = filter === "ALL" ? preview.fixtures : preview.fixtures.filter((fixture) => fixture.classification === filter);
  const where = (booking: { courtId: string | null; scheduledAt: string | null } | null) => (booking === null || booking.scheduledAt === null ? "Belum dijadwalkan" : `${booking.courtId === null ? "tanpa lapangan" : courtName.get(booking.courtId) ?? "Lapangan"}, ${formatDateTime(booking.scheduledAt, board.timezone)}`);
  const gridItems: GridItem[] = preview.fixtures.flatMap((fixture) => (fixture.proposed === null || fixture.proposed.courtId === null || fixture.proposed.scheduledAt === null ? [] : [{
    id: fixture.matchId,
    courtId: fixture.proposed.courtId,
    start: fixture.proposed.scheduledAt,
    durationMinutes: fixture.proposed.plannedDurationMinutes ?? 30,
    title: `#${fixture.matchNumber ?? "?"} · ${fixture.categoryCode ?? ""}`,
    detail: `${fixture.roundLabel ?? ""} · ${labels.get(fixture.matchId) ?? ""}`,
    locked: fixture.classification === "PRESERVED_LOCKED",
    tone: fixture.classification === "NEWLY_SCHEDULED" ? "draft" : fixture.classification === "RESCHEDULED" ? "changed" : fixture.classification === "CONFLICTED" ? "conflict" : "current",
    badge: CLASSIFICATION_LABEL[fixture.classification],
    ...(fixture.classification === "RESCHEDULED" ? { note: `sebelumnya ${where(fixture.current)}` } : {}),
  }]));
  const decided = preview.status !== "DRAFT";
  const shownValidation = validation ?? preview.validation;

  async function validate() {
    const result = await mutation.run(() => adminApi.scheduling.validate(api, runId), "");
    if (result) setValidation(result);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tinjau rencana</CardTitle>
        <CardDescription>
          Dibuat {formatDateTime(preview.createdAt, board.timezone)} · seed {preview.seed ?? "-"} · status {RUN_STATUS_LABEL[preview.status]} · revisi dasar {preview.baseScheduleRevision} (saat ini {preview.validation.currentScheduleRevision}).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Verdict validation={shownValidation} />
        {metrics.success && (
          <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Terjadwal" value={`${metrics.data.quality.final.placedItems} dari ${metrics.data.quality.final.placeableItems}`} />
            <Metric label="Selesai paling akhir" value={metrics.data.quality.final.lastEnd === null ? "-" : formatDateTime(metrics.data.quality.final.lastEnd, board.timezone)} />
            <Metric label="Total tunggu pemain" value={`${Math.round(metrics.data.quality.final.participantWaitMinutes)} menit`} />
            <Metric label="Lapangan menganggur" value={`${Math.round(metrics.data.quality.final.resourceIdleMinutes)} menit`} />
            <p className="text-xs text-slate-600 sm:col-span-2 lg:col-span-4">
              <Info aria-hidden="true" className="mr-1 inline size-3" />
              Hasil pencarian heuristik: lebih baik {Math.max(0, Math.round(metrics.data.quality.softCostImprovement))} poin dari susunan awal, tetapi tidak dijamin optimal.
              {metrics.data.capacity.insufficient && " Kapasitas lapangan dalam sesi terbukti tidak cukup untuk semua pertandingan."}
            </p>
          </dl>
        )}

        <div role="group" aria-label="Saring menurut klasifikasi" className="flex flex-wrap gap-2">
          <Button size="sm" variant={filter === "ALL" ? "default" : "outline"} aria-pressed={filter === "ALL"} onClick={() => setFilter("ALL")}>Semua ({preview.fixtures.length})</Button>
          {CLASSIFICATIONS.map((classification) => (
            <Button key={classification} size="sm" variant={filter === classification ? "default" : "outline"} aria-pressed={filter === classification} onClick={() => setFilter(classification)}>
              {CLASSIFICATION_LABEL[classification]} ({preview.counts[classification] ?? 0})
            </Button>
          ))}
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Perbandingan rencana dengan jadwal saat ini</caption>
            <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th scope="col" className="px-3 py-2">Pertandingan</th><th scope="col" className="px-3">Klasifikasi</th><th scope="col" className="px-3">Sebelumnya</th><th scope="col" className="px-3">Usulan</th><th scope="col" className="px-3">Keterangan</th></tr></thead>
            <tbody>
              {shown.map((fixture) => (
                <tr key={fixture.matchId} className="border-t border-slate-100 align-top">
                  <td className="px-3 py-2"><span className="font-semibold">#{fixture.matchNumber} · {fixture.categoryCode}</span><span className="block text-xs text-slate-600">{fixture.roundLabel} · {labels.get(fixture.matchId)}</span></td>
                  <td className="px-3 py-2"><Badge className={CLASSIFICATION_TONE[fixture.classification]}>{CLASSIFICATION_LABEL[fixture.classification]}</Badge></td>
                  <td className="px-3 py-2">{where(fixture.current)}</td>
                  <td className="px-3 py-2">{fixture.proposed === null ? "Tidak terjadwal" : `${where(fixture.proposed)} (${fixture.proposed.plannedDurationMinutes ?? "-"} mnt)`}</td>
                  <td className="px-3 py-2 text-xs text-slate-700">{fixture.explanation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <ScheduleGrid label="Papan rencana" courts={board.courts.map((court) => ({ id: court.id, name: court.name, unavailable: court.status === "UNAVAILABLE" }))} items={gridItems} windows={settings.sessions.map((session) => ({ startsAt: session.startsAt, endsAt: session.endsAt, label: session.label }))} timeZone={board.timezone} />

        <Feedback error={mutation.error} />
        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          <Button variant="outline" disabled={mutation.pending || decided} onClick={() => void validate()}>
            <RefreshCw aria-hidden="true" className="size-4" /> Validasi dengan data terkini
          </Button>
          <ApplyDialog runId={runId} disabled={decided} refresh={refresh} onRegenerate={() => onRegenerate(regenerateBody(preview))} generating={generating} />
          <DiscardDialog runId={runId} disabled={decided} refresh={refresh} />
          {preview.validation.stale && !decided && (
            <Button variant="outline" disabled={generating} onClick={() => void onRegenerate(regenerateBody(preview))}>{generating ? "Membuat rencana…" : "Buat ulang rencana"}</Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg border border-slate-200 p-3"><dt className="text-xs text-slate-500">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>;
}

/** Blockers (cannot apply) and warnings (may apply, with acknowledgement) look different on purpose. */
function Verdict({ validation }: { validation: ScheduleRunValidation }) {
  return (
    <div className="space-y-3" aria-live="polite">
      <div role="status" className={cn("flex gap-2 rounded-lg border p-3 text-sm", validation.eligible ? "border-brand-200 bg-brand-50 text-brand-900" : "border-red-200 bg-red-50 text-red-900")}>
        {validation.eligible ? <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
        <span>
          {validation.summary}
          <span className="block text-xs opacity-80">Diperiksa {new Date(validation.checkedAt).toLocaleTimeString("id-ID")}. Hasil ini hanya gambaran; saat diterapkan, server memeriksa ulang semuanya.</span>
        </span>
      </div>
      {validation.stale && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Rencana ini usang: jadwal atau data pertandingan berubah sejak rencana dibuat. Buat ulang rencana.</p>}
      {validation.blockers.length > 0 && (
        <section aria-label="Penghalang">
          <h4 className="mb-1 text-sm font-semibold text-red-900">Penghalang ({validation.blockers.length})</h4>
          <ul className="list-disc space-y-1 pl-5 text-sm text-red-900">{validation.blockers.map((blocker, index) => <li key={`${blocker.reason}-${index}`}>{blocker.message}</li>)}</ul>
        </section>
      )}
      {validation.warnings.length > 0 && (
        <section aria-label="Peringatan">
          <h4 className="mb-1 flex items-center gap-1 text-sm font-semibold text-amber-900"><AlertTriangle aria-hidden="true" className="size-4" />Peringatan ({validation.warnings.length})</h4>
          <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">{validation.warnings.slice(0, 10).map((warning, index) => <li key={index}>{warning.message}</li>)}</ul>
        </section>
      )}
      {validation.unresolvedMatchIds.length > 0 && (
        <p className="text-xs text-slate-600">{validation.unresolvedMatchIds.length} pertandingan babak gugur pesertanya belum diketahui; bebas bentrok untuk mereka tidak dijamin sampai pemenangnya diketahui.</p>
      )}
    </div>
  );
}

function ApplyDialog({ runId, disabled, refresh, onRegenerate, generating }: { runId: string; disabled: boolean; refresh: () => Promise<void>; onRegenerate: () => Promise<void>; generating: boolean }) {
  const { api } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState<ScheduleRunPreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; code: string | null } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Opening the dialog re-reads the run against the live schedule: an older validation never enables apply.
  const check = useCallback(async () => {
    setChecking(true);
    setFresh(null);
    try {
      setFresh(await adminApi.scheduling.preview(api, runId));
    } catch (cause) {
      setError({ message: plannerErrorMessage(cause), code: errorCode(cause) });
    } finally {
      setChecking(false);
    }
  }, [api, runId]);
  useEffect(() => {
    if (!open) return;
    setAcknowledged(false);
    setError(null);
    setDone(null);
    void check();
  }, [open, check]);

  const validation = fresh?.validation;
  const affected = fresh === null ? 0 : (fresh.counts.NEWLY_SCHEDULED ?? 0) + (fresh.counts.RESCHEDULED ?? 0);
  const canApply = validation !== undefined && validation.eligible && fresh?.status === "DRAFT" && (!validation.needsConfirmation || acknowledged) && !pending && !checking;

  async function apply() {
    if (validation === undefined || pending) return;
    setPending(true);
    setError(null);
    let code: string | null = null;
    try {
      const result = await adminApi.scheduling.apply(api, runId, { expectedScheduleRevision: validation.currentScheduleRevision, ...(acknowledged ? { acknowledgeWarnings: true } : {}) });
      const message = `Rencana diterapkan: ${result.changedMatchIds.length} pertandingan berubah. Revisi jadwal sekarang ${result.scheduleRevision}.`;
      setDone(message);
      toast?.notify("success", message);
    } catch (cause) {
      code = errorCode(cause) ?? "UNKNOWN";
      setError({ message: plannerErrorMessage(cause), code });
    } finally {
      // The write is decided once the API answers: the dialog may close while the planner reloads.
      setPending(false);
    }
    if (code === null) {
      await refresh();
      return;
    }
    // The answer may have changed what is known (new warnings, a newer revision): look again.
    if (code === "SCHEDULE_RUN_NEEDS_CONFIRMATION" || STALE_CODES.has(code)) await check();
    if (STALE_CODES.has(code)) await refresh();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next); }}>
      <Button disabled={disabled} onClick={() => setOpen(true)}>Terapkan rencana…</Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Terapkan rencana jadwal?</DialogTitle>
          <DialogDescription>Jadwal yang terbit akan diganti dengan rencana ini dalam satu langkah. Pertandingan yang dikunci atau sedang berlangsung tidak diubah.</DialogDescription>
        </DialogHeader>
        {checking && <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle aria-hidden="true" className="size-4 animate-spin" />Memeriksa rencana dengan jadwal terkini…</p>}
        {done !== null ? (
          <Feedback success={done} />
        ) : (
          validation !== undefined && (
            <div className="space-y-3 text-sm">
              <p><strong>{affected}</strong> pertandingan akan dijadwalkan atau dipindah (revisi jadwal {validation.currentScheduleRevision}).</p>
              <Verdict validation={validation} />
              {validation.needsConfirmation && (
                <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                  <input type="checkbox" className="mt-1" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
                  <span>Saya memahami ada kemungkinan bentrok untuk peserta babak gugur yang belum diketahui, dan akan memeriksanya lagi setelah pemenangnya diketahui.</span>
                </label>
              )}
            </div>
          )
        )}
        {error !== null && (
          <div className="space-y-2">
            <Feedback error={error.message} />
            {STALE_CODES.has(error.code ?? "") && <Button variant="outline" disabled={generating} onClick={() => { setOpen(false); void onRegenerate(); }}>Buat ulang rencana</Button>}
          </div>
        )}
        <DialogFooter>
          <DialogClose asChild><Button variant="outline" disabled={pending}>{done === null ? "Batal" : "Tutup"}</Button></DialogClose>
          {done === null && <Button disabled={!canApply} onClick={() => void apply()}>{pending ? "Menerapkan…" : "Ya, terapkan"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DiscardDialog({ runId, disabled, refresh }: { runId: string; disabled: boolean; refresh: () => Promise<void> }) {
  const { api } = useAuth();
  const mutation = usePlannerMutation(refresh);
  const [open, setOpen] = useState(false);
  async function discard() {
    const result = await mutation.run(() => adminApi.scheduling.discard(api, runId), "Rencana dibuang. Jadwal yang terbit tidak berubah.");
    if (result) {
      setOpen(false);
      await refresh();
    } else {
      // Already decided elsewhere: show the latest state.
      await refresh();
    }
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!mutation.pending) setOpen(next); }}>
      <Button variant="outline" disabled={disabled} onClick={() => { mutation.clear(); setOpen(true); }}>Buang rencana…</Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Buang rencana ini?</DialogTitle>
          <DialogDescription>Membuang rencana tidak mengubah jadwal yang sudah terbit. Rencana tetap tersimpan sebagai riwayat, tetapi tidak bisa diterapkan lagi.</DialogDescription>
        </DialogHeader>
        <Feedback error={mutation.error} />
        <DialogFooter>
          <DialogClose asChild><Button variant="outline" disabled={mutation.pending}>Batal</Button></DialogClose>
          <Button variant="destructive" disabled={mutation.pending} onClick={() => void discard()}>{mutation.pending ? "Membuang…" : "Ya, buang"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
