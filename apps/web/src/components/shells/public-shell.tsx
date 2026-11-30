import { LogIn } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { BrandLogo } from "@/components/brand-logo";
import { CourtLines } from "@/components/public/court-art";

export function PublicShell({ children }: { children: ReactNode }) {
  const isTournamentsPage =
    typeof window !== "undefined" &&
    window.location.pathname === "/tournaments";
  return (
    <div className="flex min-h-screen flex-col bg-stone-100">
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <BrandLogo />
          <nav className="flex items-center gap-1 text-sm font-semibold">
            {isTournamentsPage && (
              <Link
                href="/tournaments"
                className="hidden rounded-full px-4 py-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 sm:inline-flex"
              >
                Turnamen
              </Link>
            )}

            {/* A round icon on phones (the words would crowd the logo), the full button from sm up. */}
            <Link
              href="/login"
              aria-label="Masuk sebagai admin"
              title="Masuk sebagai admin"
              className="inline-flex size-10 items-center justify-center gap-2 rounded-full bg-slate-950 text-white transition-colors hover:bg-brand-800 sm:size-auto sm:px-4 sm:py-2"
            >
              <LogIn aria-hidden="true" className="size-4" />
              <span className="hidden sm:inline">Masuk sebagai admin</span>
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
        {children}
      </main>

      <footer className="relative overflow-hidden bg-slate-950 text-slate-400">
        <CourtLines className="pointer-events-none absolute -right-24 -bottom-16 w-[34rem] text-white/[0.04]" />
        <div className="relative mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:px-6 md:grid-cols-[1.5fr_1fr_1fr]">
          <div className="space-y-3">
            <BrandLogo inverted />
            <p className="max-w-sm text-sm leading-6">
              Jadwal, klasemen, bagan, dan hasil pertandingan dipublikasikan
              langsung oleh panitia turnamen.
            </p>
          </div>
          <FooterLinks
            title="Jelajahi"
            links={[{ href: "/tournaments", label: "Semua turnamen" }]}
          />
          <FooterLinks
            title="Panitia"
            links={[
              { href: "/login", label: "Masuk" },
              { href: "/register", label: "Daftar akun" },
            ]}
          />
        </div>
        <div className="relative border-t border-white/10">
          <p className="mx-auto max-w-6xl px-4 py-5 text-xs sm:px-6">
            © {new Date().getFullYear()} CourtControl. Semua hak dilindungi.
          </p>
        </div>
      </footer>
    </div>
  );
}

function FooterLinks({
  title,
  links,
}: {
  title: string;
  links: { href: string; label: string }[];
}) {
  return (
    <div>
      <p className="text-xs font-bold uppercase tracking-[0.16em] text-white">
        {title}
      </p>
      <ul className="mt-3 space-y-2 text-sm">
        {links.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              className="transition-colors hover:text-brand-400"
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
