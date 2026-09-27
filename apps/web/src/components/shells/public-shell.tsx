import { Trophy } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-stone-50">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link
            href="/tournaments"
            className="flex items-center gap-2 font-bold text-slate-950"
          >
            <span className="grid size-9 place-items-center rounded-xl bg-emerald-700 text-white">
              <Trophy className="size-5" />
            </span>
            Badminton tournaments
          </Link>
          <Link
            href="/login"
            className="text-sm font-semibold text-emerald-800 hover:underline"
          >
            Sign in
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        {children}
      </main>
      <footer className="border-t border-stone-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-6 text-sm text-slate-500 sm:px-6">
          Schedules and results are published by tournament officials.
        </div>
      </footer>
    </div>
  );
}
