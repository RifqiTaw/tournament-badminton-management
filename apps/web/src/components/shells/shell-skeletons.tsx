import { CourtLines } from "@/components/public/court-art";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Stand-ins for each protected area while the session is restored. They take the same
 * space as the real shell and the top of its pages, so nothing jumps when it arrives.
 */

const items = (count: number) => Array.from({ length: count }, (_, index) => index);

function TopBar({ width }: { width: string }) {
  return (
    <header className="border-b border-slate-200/70 bg-white/80">
      <div className={`mx-auto flex h-16 items-center justify-between gap-3 px-4 sm:px-6 ${width}`}>
        <div className="flex items-center gap-3">
          <Skeleton className="size-9" />
          <div className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-4 w-32" />
          </div>
        </div>
        <Skeleton className="size-10 rounded-full" />
      </div>
    </header>
  );
}

function Cards() {
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {items(3).map((card) => (
        <Skeleton key={card} className="h-52 rounded-3xl" />
      ))}
    </div>
  );
}

export function AdminSkeleton() {
  return (
    <div className="min-h-screen bg-stone-100 md:grid md:grid-cols-[88px_1fr] lg:grid-cols-[280px_1fr]">
      <aside className="sticky top-0 hidden h-screen space-y-3 overflow-hidden bg-gradient-to-b from-slate-950 via-slate-950 to-brand-950 px-5 pt-6 md:block">
        {items(10).map((row) => (
          <div key={row} className="h-11 rounded-xl bg-white/5 motion-safe:animate-pulse" />
        ))}
      </aside>
      <div className="min-w-0">
        <TopBar width="" />
        <main className="space-y-6 p-4 sm:p-6 lg:p-8">
          <Skeleton className="h-8 w-56" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {items(4).map((card) => (
              <Skeleton key={card} className="h-28 rounded-2xl" />
            ))}
          </div>
          <Skeleton className="h-96 rounded-2xl" />
        </main>
      </div>
    </div>
  );
}

export function CommunitiesSkeleton() {
  return (
    <div className="min-h-screen bg-stone-100">
      <TopBar width="max-w-6xl" />
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="relative mb-8 h-[29rem] overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-brand-950 to-brand-900 sm:h-96 lg:h-72">
          <CourtLines className="pointer-events-none absolute -right-24 -bottom-20 w-[36rem] rotate-[-8deg] text-white/[0.07]" />
        </div>
        <Skeleton className="mb-5 h-12 w-56" />
        <Cards />
      </main>
    </div>
  );
}

export function ScorerSkeleton() {
  return (
    <div className="min-h-screen bg-stone-100 pb-24">
      <TopBar width="max-w-5xl" />
      <main className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
        <Skeleton className="h-8 w-48" />
        {items(3).map((card) => (
          <Skeleton key={card} className="h-36 rounded-2xl" />
        ))}
      </main>
      <div className="fixed inset-x-3 bottom-3 mx-auto h-[3.75rem] max-w-sm rounded-2xl bg-slate-950/95" />
    </div>
  );
}

/** The monitor is black, so a TV never flashes white while it signs in. */
export function MonitorSkeleton() {
  return <div className="min-h-screen bg-black" />;
}

export function PrintSkeleton() {
  return (
    <div className="min-h-screen bg-white p-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-8 w-2/3" />
        {items(8).map((row) => (
          <Skeleton key={row} className="h-10" />
        ))}
      </div>
    </div>
  );
}
