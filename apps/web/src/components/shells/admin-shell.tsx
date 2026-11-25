"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  ArrowLeftRight,
  CalendarDays,
  ExternalLink,
  LayoutDashboard,
  ListChecks,
  Megaphone,
  Receipt,
  MapPin,
  Menu,
  Trophy,
  UserRound,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";

import { AccountMenu } from "@/components/auth/account-menu";
import { useAuth } from "@/components/auth/auth-provider";
import { BrandLogo } from "@/components/brand-logo";
import { CommunityAvatar } from "@/components/communities/community-avatar";
import { CourtLines } from "@/components/public/court-art";
import { communityRoleLabel } from "@/lib/labels";
import { cn } from "@/lib/utils";

type NavItem = { href: string; label: string; icon: LucideIcon };

const navigationGroups: { title: string; items: NavItem[] }[] = [
  {
    title: "Utama",
    items: [
      { href: "/admin", label: "Dasbor", icon: LayoutDashboard },
      { href: "/admin/tournaments", label: "Turnamen", icon: Trophy },
      { href: "/admin/matches", label: "Pertandingan", icon: ListChecks },
      { href: "/admin/call-desk", label: "Meja panggil", icon: Megaphone },
      { href: "/admin/shuttles", label: "Rekap kok", icon: Receipt },
    ],
  },
  {
    title: "Peserta",
    items: [
      { href: "/admin/players", label: "Pemain", icon: UserRound },
      { href: "/admin/teams", label: "Tim", icon: UsersRound },
      {
        href: "/admin/registrations",
        label: "Pendaftaran",
        icon: CalendarDays,
      },
    ],
  },
  {
    title: "Fasilitas",
    items: [{ href: "/admin/courts", label: "Lapangan", icon: MapPin }],
  },
];

const navigation = navigationGroups.flatMap((group) => group.items);

/**
 * Hidden only while the sidebar is the icon rail (md up to lg). The mobile drawer
 * sits below md, so it always shows the full sidebar.
 */
const RAIL_HIDDEN = "md:max-lg:hidden";

function isActive(pathname: string, href: string) {
  return href === "/admin"
    ? pathname === "/admin"
    : pathname === href || pathname.startsWith(`${href}/`);
}

export function AdminShell({ children }: { children: ReactNode }) {
  const { currentCommunity } = useAuth();
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const current = navigation.find((item) => isActive(pathname, item.href));

  return (
    <div className="min-h-screen bg-stone-100 md:grid md:grid-cols-[88px_1fr] lg:grid-cols-[280px_1fr]">
      <aside className="sticky top-0 hidden h-screen md:block">
        <SidebarContent pathname={pathname} label="Navigasi admin" />
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/80 backdrop-blur-md">
          <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <DialogPrimitive.Root
                open={drawerOpen}
                onOpenChange={setDrawerOpen}
              >
                <DialogPrimitive.Trigger asChild>
                  <button
                    type="button"
                    aria-label="Buka menu"
                    className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-sm transition-colors hover:bg-slate-50 md:hidden"
                  >
                    <Menu className="size-5" />
                  </button>
                </DialogPrimitive.Trigger>
                <DialogPrimitive.Portal>
                  <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-sm data-[state=open]:motion-safe:animate-fade-in" />
                  <DialogPrimitive.Content
                    aria-describedby={undefined}
                    className="fixed inset-y-0 left-0 z-50 w-[85vw] max-w-[300px] shadow-2xl outline-none data-[state=open]:motion-safe:animate-slide-in-left"
                  >
                    <DialogPrimitive.Title className="sr-only">
                      Menu admin
                    </DialogPrimitive.Title>
                    <SidebarContent
                      pathname={pathname}
                      label="Navigasi admin (ponsel)"
                      onNavigate={() => setDrawerOpen(false)}
                    />
                    <DialogPrimitive.Close
                      aria-label="Tutup menu"
                      className="absolute top-6 right-4 grid size-9 cursor-pointer place-items-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      <X className="size-5" />
                    </DialogPrimitive.Close>
                  </DialogPrimitive.Content>
                </DialogPrimitive.Portal>
              </DialogPrimitive.Root>
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-slate-500">
                  <span className="lg:hidden">
                    {currentCommunity?.name ?? "Belum memilih komunitas"}
                  </span>
                  <span className="hidden lg:inline">Halaman admin</span>
                </p>
                <p className="truncate font-bold text-slate-950">
                  {current?.label ?? "Admin"}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Link
                href="/communities"
                aria-label="Komunitas"
                title="Kelola komunitas"
                className="inline-flex size-10 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-sm transition-colors hover:border-brand-300 hover:bg-brand-50 hover:text-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 sm:size-11"
              >
                <UsersRound aria-hidden="true" className="size-4 sm:size-5" />
              </Link>
              <AccountMenu />
            </div>
          </div>
        </header>
        <main
          key={pathname}
          className="p-4 motion-safe:animate-fade-up sm:p-6 lg:p-8"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

function SidebarContent({
  pathname,
  label,
  onNavigate,
}: {
  pathname: string;
  label: string;
  onNavigate?: () => void;
}) {
  const { currentCommunity } = useAuth();

  return (
    <div className="scrollbar-none relative flex h-full flex-col overflow-x-hidden overflow-y-auto overscroll-contain bg-gradient-to-b from-slate-950 via-slate-950 to-brand-950 text-white">
      <div className="pointer-events-none absolute -top-24 -left-24 size-64 rounded-full bg-brand-500/15 blur-3xl" />
      <CourtLines className="pointer-events-none absolute -bottom-10 -left-16 w-[26rem] rotate-90 text-white/[0.04]" />

      <div className="relative flex px-5 pt-6 md:max-lg:justify-center md:max-lg:px-0">
        <BrandLogo href="/admin" inverted textClassName={RAIL_HIDDEN} />
      </div>

      {/* Active community */}
      <div className="relative mx-4 mt-6 rounded-2xl border border-white/10 bg-white/[0.06] p-3 backdrop-blur md:max-lg:mx-auto md:max-lg:border-0 md:max-lg:bg-transparent md:max-lg:p-0">
        {currentCommunity ? (
          <div className="flex items-center gap-3">
            <Link
              href="/communities"
              onClick={onNavigate}
              title={`${currentCommunity.name} · ganti komunitas`}
              className="shrink-0 rounded-xl transition-transform hover:scale-105"
            >
              <CommunityAvatar
                name={currentCommunity.name}
                className="size-10 text-sm"
              />
            </Link>
            <div className={cn("min-w-0 flex-1", RAIL_HIDDEN)}>
              <p className="truncate text-sm font-semibold">
                {currentCommunity.name}
              </p>
              <p className="text-xs text-slate-400">
                {communityRoleLabel[currentCommunity.role]}
              </p>
            </div>
            <Link
              href="/communities"
              onClick={onNavigate}
              aria-label="Ganti komunitas"
              title="Ganti komunitas"
              className={cn(
                "grid size-8 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white",
                RAIL_HIDDEN,
              )}
            >
              <ArrowLeftRight className="size-4" />
            </Link>
          </div>
        ) : (
          <Link
            href="/communities"
            onClick={onNavigate}
            className="text-sm text-slate-300 hover:text-white"
          >
            Pilih komunitas →
          </Link>
        )}
      </div>

      <nav
        aria-label={label}
        className="relative mt-6 flex-1 space-y-6 px-3 pb-2"
      >
        {navigationGroups.map((group, groupIndex) => (
          <div key={group.title}>
            <p
              className={cn(
                "px-3 text-[11px] font-bold uppercase tracking-[0.16em] text-slate-500",
                RAIL_HIDDEN,
              )}
            >
              {group.title}
            </p>
            {groupIndex > 0 && (
              <div className="mx-auto mb-3 hidden h-px w-8 bg-white/10 md:max-lg:block" />
            )}
            <ul className="mt-2 space-y-1">
              {group.items.map(({ href, label: itemLabel, icon: Icon }) => {
                const active = isActive(pathname, href);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      onClick={onNavigate}
                      title={itemLabel}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-200 md:max-lg:justify-center md:max-lg:px-0",
                        active
                          ? "bg-white/10 text-white shadow-inner"
                          : "text-slate-400 hover:bg-white/5 hover:text-white lg:hover:translate-x-0.5",
                      )}
                    >
                      {active && (
                        <span className="absolute top-1/2 -left-3 h-6 w-1 -translate-y-1/2 rounded-r-full bg-accent-400" />
                      )}
                      <span
                        className={cn(
                          "grid size-8 shrink-0 place-items-center rounded-lg transition-all duration-200",
                          active
                            ? "bg-gradient-to-br from-brand-400 to-brand-700 text-white shadow-lg shadow-brand-500/30"
                            : "bg-white/5 text-slate-400 group-hover:scale-105 group-hover:text-brand-300",
                        )}
                      >
                        <Icon className="size-4" />
                      </span>
                      <span className={RAIL_HIDDEN}>{itemLabel}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Public site */}
      {/* <div
        className={cn(
          "relative overflow-hidden rounded-2xl bg-gradient-to-br from-brand-600 to-brand-800 p-4",
          RAIL_HIDDEN,
        )}
      >
        <Shuttlecock className="absolute -top-2 -right-2 size-14 text-white/90 motion-safe:animate-float" />
        <p className="text-sm font-bold">Halaman publik</p>
        <p className="mt-1 pr-10 text-xs text-brand-100">
          Lihat turnamen seperti yang dilihat peserta.
        </p>
        <Link
          href="/tournaments"
          target="_blank"
          className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-brand-800 transition-colors hover:bg-brand-50"
        >
          Buka <ExternalLink className="size-3" />
        </Link>
      </div> */}
      <Link
        href="/tournaments"
        target="_blank"
        title="Halaman publik"
        aria-label="Halaman publik"
        className="mx-auto mb-5 hidden size-10 place-items-center rounded-xl bg-gradient-to-br from-brand-600 to-brand-800 text-white transition-transform hover:scale-105 md:max-lg:grid"
      >
        <ExternalLink className="size-4" />
      </Link>
    </div>
  );
}
