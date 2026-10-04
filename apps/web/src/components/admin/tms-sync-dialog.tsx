"use client";

import type {
  TmsCategoryAction,
  TmsEventSummary,
  TmsSyncPlan,
} from "@tournament/contracts";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { Feedback, errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminMutation } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { ApiClientError } from "@/lib/api/client";

const ACTION_LABEL: Record<TmsCategoryAction, string> = {
  CREATE: "Kategori baru",
  SYNC: "Diperbarui",
  LOCKED: "Undian selesai — tim tidak diubah",
  BLOCKED: "Tidak diimpor",
};

function describeError(error: unknown): string {
  if (
    error instanceof ApiClientError &&
    error.code === "INTEGRATION_NOT_CONFIGURED"
  )
    return "Sinkronisasi TMS belum diatur di server. Tambahkan TMS_API_BASE_URL dan TMS_API_PASSKEY ke file .env API, lalu jalankan ulang API.";
  return errorMessage(error);
}

function dateRange(event: Pick<TmsEventSummary, "startDate" | "endDate">) {
  if (!event.startDate) return "Tanggal belum diisi";
  return event.endDate && event.endDate !== event.startDate
    ? `${event.startDate} – ${event.endDate}`
    : event.startDate;
}

type Step =
  | { kind: "list" }
  | { kind: "plan"; event: { externalId: number; name: string } };

/**
 * Imports a TMS event as a tournament, or refreshes one imported earlier. Only event
 * details, categories, players and registrations come from TMS; formats, configuration,
 * stages and brackets stay as they are set here. Every sync is previewed first.
 *
 * With `eventId`, the dialog opens straight on that event's preview (tournament page).
 */
export function TmsSyncDialog({
  communityId,
  eventId,
  eventName,
  trigger,
  onSynced,
}: {
  communityId: string;
  eventId?: number;
  eventName?: string;
  trigger: ReactNode;
  onSynced?: (plan: TmsSyncPlan) => void;
}) {
  const [open, setOpen] = useState(false);
  const initial: Step =
    eventId === undefined
      ? { kind: "list" }
      : {
          kind: "plan",
          event: { externalId: eventId, name: eventName ?? `#${eventId}` },
        };
  const [step, setStep] = useState<Step>(initial);

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) setStep(initial);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {step.kind === "list" ? "Sinkronkan" : step.event.name}
          </DialogTitle>
          <DialogDescription>
            Detail event, kategori, pemain, dan pendaftaran sudah
            dikonfirmasi. Setiap pendaftaran terkonfirmasi
            langsung menjadi tim. Format, aturan, babak, dan bagan tetap diatur
            di sini — kategori baru perlu dipilih formatnya setelah impor.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[70vh] overflow-y-auto px-1">
          {open && step.kind === "list" && (
            <EventList
              communityId={communityId}
              onReview={(event) => setStep({ kind: "plan", event })}
            />
          )}
          {open && step.kind === "plan" && (
            <PlanStep
              communityId={communityId}
              event={step.event}
              onBack={
                eventId === undefined
                  ? () => setStep({ kind: "list" })
                  : undefined
              }
              onSynced={onSynced}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EventList({
  communityId,
  onReview,
}: {
  communityId: string;
  onReview: (event: { externalId: number; name: string }) => void;
}) {
  const { api } = useAuth();
  const [state, setState] = useState<{
    events: TmsEventSummary[] | null;
    error: unknown;
  }>({ events: null, error: null });

  useEffect(() => {
    let active = true;
    adminApi.tms
      .events(api, communityId)
      .then((result) => {
        if (active) setState({ events: result.data, error: null });
      })
      .catch((error: unknown) => {
        if (active) setState({ events: null, error });
      });
    return () => {
      active = false;
    };
  }, [api, communityId]);

  if (state.error)
    return <ErrorState description={describeError(state.error)} />;
  if (!state.events) return <LoadingState label="Memuat event dari TMS…" />;
  if (state.events.length === 0)
    return (
      <EmptyState
        title="Tidak ada event untuk disinkronkan"
        description="TMS tidak punya event aktif yang belum disinkronkan, dan komunitas ini belum pernah mengimpor event."
      />
    );

  return (
    <div className="space-y-3">
      {state.events.map((event) => (
        <div
          key={event.externalId}
          className="rounded-xl border border-slate-200 p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold">{event.name}</p>
              <p className="text-sm text-slate-500">
                {dateRange(event)} · {event.venue ?? "Tempat belum diisi"}
              </p>
            </div>
            {event.link ? (
              <Badge variant="secondary">Sudah diimpor</Badge>
            ) : (
              <Badge>Baru di TMS</Badge>
            )}
          </div>
          {event.tms && (
            <div className="mt-3 space-y-2">
              <p className="text-sm text-slate-600">
                {event.tms.registrations} pendaftaran terkonfirmasi
              </p>
              <div className="flex flex-wrap gap-1.5">
                {event.tms.categories.map((category) => (
                  <Badge key={category.externalId} variant="outline">
                    {category.name} · {category.registrations}
                  </Badge>
                ))}
              </div>
            </div>
          )}
          {event.link && (
            <p className="mt-2 text-sm text-slate-600">
              Diimpor sebagai{" "}
              <span className="font-medium">{event.link.tournamentName}</span> ·
              terakhir diperbarui{" "}
              {new Date(event.link.lastSyncedAt).toLocaleString("id-ID")}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() =>
                onReview({ externalId: event.externalId, name: event.name })
              }
            >
              {event.link ? (
                <RefreshCw className="size-4" />
              ) : (
                <ArrowRight className="size-4" />
              )}
              {event.link ? "Tinjau pembaruan" : "Tinjau impor"}
            </Button>
            {event.link && (
              <Button asChild size="sm" variant="outline">
                <Link href={`/admin/tournaments/${event.link.tournamentId}`}>
                  Buka turnamen
                </Link>
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function PlanStep({
  communityId,
  event,
  onBack,
  onSynced,
}: {
  communityId: string;
  event: { externalId: number; name: string };
  onBack?: () => void;
  onSynced?: (plan: TmsSyncPlan) => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const [preview, setPreview] = useState<{
    plan: TmsSyncPlan | null;
    error: unknown;
  }>({ plan: null, error: null });
  const [result, setResult] = useState<TmsSyncPlan | null>(null);

  useEffect(() => {
    let active = true;
    adminApi.tms
      .preview(api, event.externalId, communityId)
      .then((plan) => {
        if (active) setPreview({ plan, error: null });
      })
      .catch((error: unknown) => {
        if (active) setPreview({ plan: null, error });
      });
    return () => {
      active = false;
    };
  }, [api, communityId, event.externalId]);

  async function sync() {
    const plan = await mutation.run(
      () => adminApi.tms.sync(api, event.externalId, communityId),
      preview.plan?.tournamentAction === "CREATE"
        ? "Event berhasil diimpor dari TMS."
        : "Turnamen berhasil diperbarui dari TMS.",
    );
    if (plan) {
      setResult(plan);
      onSynced?.(plan);
    }
  }

  const back = onBack && !result && (
    <Button variant="ghost" size="sm" onClick={onBack}>
      <ArrowLeft className="size-4" />
      Kembali ke daftar event
    </Button>
  );
  if (preview.error)
    return (
      <div className="space-y-3">
        <ErrorState description={describeError(preview.error)} />
        {back}
      </div>
    );
  if (!preview.plan)
    return <LoadingState label="Mengecek apa saja yang akan berubah…" />;

  const plan = result ?? preview.plan;
  return (
    <div className="space-y-4">
      {result ? (
        <div
          role="status"
          className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
          Sinkronisasi selesai. Perubahan di bawah sudah diterapkan.
        </div>
      ) : (
        <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          Pratinjau — belum ada yang berubah.{" "}
          {plan.tournamentAction === "CREATE"
            ? "Draf turnamen baru akan dibuat."
            : "Turnamen yang sudah ada akan diperbarui."}
        </p>
      )}
      <PlanSummary plan={plan} />
      <Feedback error={mutation.error} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {back || <span />}
        {result ? (
          result.tournamentId && (
            <Button asChild>
              <Link href={`/admin/tournaments/${result.tournamentId}`}>
                Buka turnamen
                <ArrowRight className="size-4" />
              </Link>
            </Button>
          )
        ) : (
          <Button disabled={mutation.pending} onClick={() => void sync()}>
            <RefreshCw className="size-4" />
            {mutation.pending
              ? "Menyinkronkan…"
              : plan.tournamentAction === "CREATE"
                ? "Impor event"
                : "Sinkronkan sekarang"}
          </Button>
        )}
      </div>
    </div>
  );
}

function PlanSummary({ plan }: { plan: TmsSyncPlan }) {
  const notes = [
    ...plan.warnings,
    ...plan.categories.flatMap((category) =>
      category.differences.map(
        (difference) => `${category.name}: ${difference}`,
      ),
    ),
  ];
  const newCategories = plan.categories.filter(
    (category) => category.action === "CREATE",
  ).length;
  const anyPending = plan.categories.some(
    (category) => category.pendingToCreate > 0,
  );
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Pemain baru" value={plan.playersToCreate} />
        <Stat label="Pemain yang sudah ada" value={plan.playersMatched} />
        <Stat label="Data pemain diperbarui" value={plan.playersToUpdate} />
      </div>
      {newCategories > 0 && (
        <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          {newCategories} kategori baru belum punya format pertandingan. Setelah
          impor, buka setiap kategori dan pilih formatnya (fase grup + sistem
          gugur, fase grup saja, atau sistem gugur saja) di tab Format &amp;
          aturan.
        </p>
      )}
      {plan.categories.length === 0 ? (
        <p className="text-sm text-slate-500">
          TMS belum punya pendaftaran terkonfirmasi untuk event ini.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Kategori</TableHead>
              <TableHead>Yang terjadi</TableHead>
              <TableHead>Tim baru</TableHead>
              {anyPending && <TableHead>Menunggu (kategori penuh)</TableHead>}
              <TableHead>Dibatalkan</TableHead>
              <TableHead>Tidak berubah</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.categories.map((category) => (
              <TableRow key={category.externalId}>
                <TableCell className="font-medium">{category.name}</TableCell>
                <TableCell>
                  <Badge
                    variant={
                      category.action === "LOCKED" ||
                      category.action === "BLOCKED"
                        ? "destructive"
                        : category.action === "CREATE"
                          ? "default"
                          : "secondary"
                    }
                  >
                    {ACTION_LABEL[category.action]}
                  </Badge>
                </TableCell>
                <TableCell>{category.teamsToCreate}</TableCell>
                {anyPending && <TableCell>{category.pendingToCreate}</TableCell>}
                <TableCell>{category.registrationsToCancel}</TableCell>
                <TableCell>{category.unchanged}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {notes.length > 0 && (
        <Notice title="Perlu diperhatikan">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </Notice>
      )}
      {plan.skipped.length > 0 && (
        <Notice title="Pendaftaran yang dilewati (perbaiki di TMS, lalu sinkronkan lagi)">
          {plan.skipped.map((entry) => (
            <li key={`${entry.registrationId}-${entry.reason}`}>
              Pendaftaran TMS #{entry.registrationId}: {entry.reason}
            </li>
          ))}
        </Notice>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <p className="text-2xl font-bold tabular-nums">{value}</p>
      <p className="text-xs text-slate-500">{label}</p>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="size-4" />
        {title}
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5">{children}</ul>
    </div>
  );
}
