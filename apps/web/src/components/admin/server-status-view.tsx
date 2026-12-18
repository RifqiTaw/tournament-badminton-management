"use client";

import type { ServerStatus, ServerStatusLevel } from "@tournament/contracts";
import { CheckCircle2, OctagonAlert, TriangleAlert } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { ApiClientError } from "@/lib/api/client";
import { statusApi } from "@/lib/api/status";
import { cn } from "@/lib/utils";

/** How often the figures are asked for again while the tab is shown. */
export const STATUS_REFRESH_MS = 10_000;

const LEVEL = {
  OK: {
    label: "Semua normal",
    icon: CheckCircle2,
    box: "border-emerald-200 bg-emerald-50 text-emerald-900",
  },
  WARN: {
    label: "Perlu diperhatikan",
    icon: TriangleAlert,
    box: "border-amber-300 bg-amber-50 text-amber-900",
  },
  CRITICAL: {
    label: "Bermasalah",
    icon: OctagonAlert,
    box: "border-red-300 bg-red-50 text-red-900",
  },
} satisfies Record<
  ServerStatusLevel,
  { label: string; icon: typeof CheckCircle2; box: string }
>;

const number = (value: number, digits = 0) =>
  value.toLocaleString("id-ID", { maximumFractionDigits: digits });

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${number(bytes / 1024 ** 3, 1)} GB`;
  if (bytes >= 1024 ** 2) return `${number(bytes / 1024 ** 2)} MB`;
  return `${number(bytes / 1024)} KB`;
}

export function formatDuration(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} hari ${hours} jam`;
  if (hours > 0) return `${hours} jam ${minutes} menit`;
  return `${minutes} menit`;
}

function percent(part: number, whole: number): number {
  return whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0;
}

function Row({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: ReactNode;
}) {
  return (
    <div className="py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-sm text-slate-600">{label}</dt>
        <dd className="text-right text-sm font-semibold tabular-nums text-slate-900">
          {value}
        </dd>
      </div>
      {children}
    </div>
  );
}

/** How full something is; red from `danger`, amber from `warn` (both of the used share). */
function Meter({
  used,
  warn,
  danger,
  label,
}: {
  used: number;
  warn: number;
  danger: number;
  label: string;
}) {
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(used)}
      className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100"
    >
      <div
        className={cn(
          "h-full rounded-full",
          used >= danger
            ? "bg-red-500"
            : used >= warn
              ? "bg-amber-500"
              : "bg-emerald-500",
        )}
        style={{ width: `${used}%` }}
      />
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="divide-y divide-slate-100">{children}</dl>
      </CardContent>
    </Card>
  );
}

function Details({ status }: { status: ServerStatus }) {
  const { server, app, database, backup, realtime } = status;
  const memoryUsed = percent(
    server.memoryTotalBytes - server.memoryAvailableBytes,
    server.memoryTotalBytes,
  );
  const diskUsed =
    server.diskTotalBytes !== null && server.diskFreeBytes !== null
      ? percent(server.diskTotalBytes - server.diskFreeBytes, server.diskTotalBytes)
      : null;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Section title="Aplikasi">
        <Row
          label="Database"
          value={
            database.ok
              ? `Menjawab (${number(database.latencyMs ?? 0, 1)} ms)`
              : "Tidak menjawab"
          }
        />
        <Row label="Penonton sekarang" value={number(realtime.viewers)} />
        <Row label="Memori aplikasi" value={formatBytes(app.memoryBytes)} />
        <Row label="Menyala sejak restart" value={formatDuration(app.uptimeSeconds)} />
      </Section>
      <Section title="Server">
        <Row
          label="Memori terpakai"
          value={`${formatBytes(server.memoryTotalBytes - server.memoryAvailableBytes)} dari ${formatBytes(server.memoryTotalBytes)}`}
        >
          <Meter used={memoryUsed} warn={85} danger={93} label="Memori terpakai" />
        </Row>
        {server.diskTotalBytes !== null && server.diskFreeBytes !== null && diskUsed !== null && (
          <Row
            label="Disk terpakai"
            value={`${formatBytes(server.diskTotalBytes - server.diskFreeBytes)} dari ${formatBytes(server.diskTotalBytes)}`}
          >
            <Meter used={diskUsed} warn={85} danger={95} label="Disk terpakai" />
          </Row>
        )}
        <Row
          label="Beban prosesor"
          value={
            server.load1 === null
              ? "Tidak tersedia"
              : `${number(server.load1, 2)} (${server.cpuCount} inti)`
          }
        />
        <Row label="Server menyala" value={formatDuration(server.systemUptimeSeconds)} />
      </Section>
      <Section title="Backup database">
        <Row
          label="Terakhir"
          value={
            backup.lastAt === null
              ? "Tidak ada"
              : `${new Date(backup.lastAt).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })} (${backup.ageHours} jam lalu)`
          }
        />
        {backup.lastSizeBytes !== null && (
          <Row label="Ukuran" value={formatBytes(backup.lastSizeBytes)} />
        )}
      </Section>
    </div>
  );
}

export function ServerStatusView() {
  const { api } = useAuth();
  const { data, error, lastError, loading, reload } = useAdminResource(
    () => statusApi.get(api),
    [api],
  );

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void reload();
    }, STATUS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  if (error instanceof ApiClientError && error.status === 403) {
    return (
      <ErrorState
        title="Akun ini tidak boleh melihat status server"
        description="Tambahkan email akun ini ke STATUS_VIEWER_EMAILS di pengaturan server, lalu mulai ulang aplikasi."
      />
    );
  }
  if (data === null && loading) return <LoadingState label="Memeriksa server…" />;
  if (data === null) {
    return (
      <ErrorState
        title="Status server tidak bisa dibaca"
        description="Kalau halaman lain juga tidak terbuka, server mungkin sedang bermasalah."
      />
    );
  }

  const level = LEVEL[data.level];
  const Icon = level.icon;
  return (
    <>
      <PageHeading
        eyebrow="Server"
        title="Status server"
        description="Kondisi server dan aplikasi, diperbarui otomatis tiap 10 detik."
      />
      <div
        role="status"
        className={cn("mb-4 rounded-xl border p-4", level.box)}
      >
        <div className="flex items-center gap-2.5">
          <Icon aria-hidden="true" className="size-6 shrink-0" />
          <p className="text-lg font-bold">{level.label}</p>
        </div>
        {data.problems.length > 0 && (
          <ul className="mt-2 list-disc space-y-1 pl-9 text-sm">
            {data.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs opacity-75">
          Dicek {new Date(data.checkedAt).toLocaleTimeString("id-ID")}
          {lastError !== null && " · gagal memperbarui, menampilkan data terakhir"}
        </p>
      </div>
      <Details status={data} />
    </>
  );
}
