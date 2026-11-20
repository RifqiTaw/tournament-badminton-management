"use client";

import type { AdminTournamentDetail } from "@tournament/contracts";
import { ArrowLeft, FileSpreadsheet, Printer } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { dateRange } from "@/lib/dates";
import { safeFileName } from "@/lib/export/xlsx";

/**
 * The frame of a printable document: a toolbar (hidden on paper) with "save as PDF"
 * through the browser's print dialog and an Excel download, then the sheet itself.
 *
 * The PDF comes from the browser's own print dialog rather than a PDF library: it
 * keeps the bundle small, renders text as text (searchable, sharp at any zoom) and
 * Chrome names the file after `document.title`, which is set here.
 */
export function PrintFrame({
  documentTitle,
  orientation,
  onExcel,
  backHref,
  controls,
  children,
}: {
  /** Also the default PDF file name. */
  documentTitle: string;
  orientation: "portrait" | "landscape";
  onExcel?: () => void;
  backHref?: string;
  /** Options shown in the toolbar (day, layout…); never printed. */
  controls?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const previous = document.title;
    document.title = safeFileName(documentTitle);
    return () => {
      document.title = previous;
    };
  }, [documentTitle]);

  return (
    <div className="print-sheet min-h-screen bg-white text-slate-900">
      <style>{`@page { size: A4 ${orientation}; margin: 10mm; }`}</style>
      <div className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-3 px-4 py-3">
          {backHref ? (
            <Button asChild variant="ghost" size="sm">
              <a href={backHref}>
                <ArrowLeft aria-hidden="true" className="size-4" />
                Kembali
              </a>
            </Button>
          ) : null}
          <p className="min-w-0 flex-1 truncate font-semibold">{documentTitle}</p>
          {controls}
          {onExcel ? (
            <Button variant="outline" size="sm" onClick={onExcel}>
              <FileSpreadsheet aria-hidden="true" className="size-4" />
              Unduh Excel
            </Button>
          ) : null}
          <Button size="sm" onClick={() => window.print()}>
            <Printer aria-hidden="true" className="size-4" />
            Cetak / simpan PDF
          </Button>
        </div>
        <p className="mx-auto max-w-[1200px] px-4 pb-2 text-xs text-slate-500">
          Untuk PDF, pilih tujuan <strong>Simpan sebagai PDF</strong> di jendela cetak. Kertas A4{" "}
          {orientation === "landscape" ? "mendatar" : "tegak"}.
        </p>
      </div>
      <main className="mx-auto max-w-[1200px] p-4 print:max-w-none print:p-0">{children}</main>
    </div>
  );
}

/** Loading and error states for a print page, outside the sheet. */
export function PrintPending({ error, label }: { error: unknown; label: string }) {
  return (
    <main className="mx-auto max-w-xl p-6">
      {error ? <ErrorState description={errorMessage(error)} /> : <LoadingState label={label} />}
    </main>
  );
}

/** The heading every printed document starts with. */
export function PrintHeading({
  tournament,
  title,
  subtitle,
}: {
  tournament: Pick<AdminTournamentDetail, "name" | "venue" | "startDate" | "endDate" | "organizerName">;
  title: string;
  subtitle?: string;
}) {
  const place = [tournament.venue, dateRange(tournament.startDate, tournament.endDate)].filter(Boolean).join(" · ");
  return (
    <header className="mb-4 flex items-end justify-between gap-4 border-b-2 border-slate-900 pb-2">
      <div className="min-w-0">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          {tournament.organizerName ? `${tournament.organizerName} · ` : ""}
          {tournament.name}
        </p>
        <h1 className="text-xl font-bold leading-tight">{title}</h1>
        {subtitle ? <p className="text-xs text-slate-600">{subtitle}</p> : null}
      </div>
      <div className="shrink-0 text-right text-[10px] leading-snug text-slate-500">
        {place ? <p>{place}</p> : null}
        <p>
          Dicetak{" "}
          {new Date().toLocaleString("id-ID", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
        </p>
      </div>
    </header>
  );
}

/** A small select for the print toolbar. */
export function ToolbarSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-slate-500">{label}</span>
      <select
        className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
