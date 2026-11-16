"use client";

import { ChevronDown, LogOut } from "lucide-react";
import { useRouter } from "next/navigation";

import { initials } from "@/components/communities/community-avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { useAuth } from "./auth-provider";

export function AccountMenu() {
  const { logout, user } = useAuth();
  const router = useRouter();
  const name = user?.fullName ?? "Akun";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Menu akun ${name}`}
          className="group inline-flex size-10 cursor-pointer items-center justify-center rounded-full border border-slate-200 bg-white p-1 text-sm font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 sm:h-11 sm:w-auto sm:justify-start sm:gap-2.5 sm:py-1 sm:pr-3 sm:pl-1"
        >
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand-500 to-brand-800 text-[11px] font-bold text-white ring-2 ring-white"
          >
            {initials(name)}
          </span>
          <span className="hidden max-w-36 truncate text-left sm:block">
            {name}
          </span>
          <ChevronDown className="hidden size-4 text-slate-400 transition-transform group-data-[state=open]:rotate-180 sm:block" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64 rounded-2xl border-slate-200/80 p-2 shadow-xl shadow-slate-900/10"
      >
        <DropdownMenuItem
          className="flex items-center gap-2 rounded-xl px-3 py-2.5 font-medium text-red-700 focus:bg-red-50 focus:text-red-800 cursor-pointer hover:bg-red-50 hover:text-red-800"
          onSelect={() => {
            void logout().then(() => router.push("/login"));
          }}
        >
          <LogOut className="size-4" />
          Keluar
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
