import { ClipboardList, Trophy, Users } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { AccountMenu } from "@/components/auth/account-menu";
import { FullScreenButton } from "@/components/scorer/full-screen-button";

const bottomLinks = [
  { href: "/scorer", label: "Tugas saya", icon: ClipboardList },
  { href: "/communities", label: "Komunitas", icon: Users },
  { href: "/tournaments", label: "Publik", icon: Trophy },
];

export function ScorerShell({ children }: { children: ReactNode }) {
  return (
    <div data-app-frame className="min-h-screen bg-stone-100 pb-24">
      <header data-app-chrome className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-800 text-white shadow-md shadow-brand-900/20">
              <ClipboardList className="size-5" />
            </span>
            <div className="min-w-0">
              <p className="truncate font-bold text-slate-950">
                Wasit
              </p>
              <p className="hidden truncate text-xs text-slate-500 sm:block">
                Skor langsung tersimpan
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/communities"
              aria-label="Komunitas"
              className="hidden items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:bg-slate-50 sm:inline-flex"
            >
              <Users className="size-4" />
              Komunitas
            </Link>
            <span data-shell-full-screen className="contents">
              <FullScreenButton />
            </span>
            <AccountMenu />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl p-4 sm:p-6">{children}</main>
      <nav
        data-app-chrome
        aria-label="Navigasi pencatat skor"
        className="fixed inset-x-3 bottom-3 z-20 mx-auto grid max-w-sm grid-cols-3 gap-1 rounded-2xl border border-white/10 bg-slate-950/95 p-1.5 shadow-2xl shadow-slate-950/30 backdrop-blur"
      >
        {bottomLinks.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Icon className="size-5" />
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
