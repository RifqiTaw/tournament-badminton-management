import { Skeleton } from "@/components/ui/skeleton";

/** Stands in for a section (schedule, standings, bracket...) while its data is read. */
export function SectionSkeleton() {
  return (
    <div role="status" aria-label="Memuat halaman" className="space-y-5">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-14 rounded-2xl" />
      <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center justify-between gap-6 p-5">
            <Skeleton className="h-10 flex-1" />
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-10 flex-1" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A whole tournament page: shown the moment its card is clicked. */
export function TournamentSkeleton() {
  return (
    <>
      <div aria-hidden="true">
        <div className="mb-4 space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <Skeleton className="h-10 w-36" />
          <Skeleton className="h-8 w-3/4 max-w-md" />
          <Skeleton className="h-4 w-1/2 max-w-xs" />
        </div>
        <Skeleton className="mb-6 h-16 rounded-2xl" />
      </div>
      <SectionSkeleton />
    </>
  );
}
