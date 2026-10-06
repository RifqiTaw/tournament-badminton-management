import { ArrowLeft, Radio, Trophy, Workflow } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { BrandLogo } from "@/components/brand-logo";
import { CourtLines, Shuttlecock } from "@/components/public/court-art";

const FEATURES = [
  {
    icon: Workflow,
    title: "Undian dan bagan otomatis",
    description: "Fase grup dan sistem gugur tersusun dalam beberapa klik.",
  },
  {
    icon: Radio,
    title: "Skor langsung dari lapangan",
    description: "Pencatat skor mengirim hasil reli secara waktu nyata.",
  },
  {
    icon: Trophy,
    title: "Klasemen dan hasil publik",
    description: "Peserta dan penonton bisa memantau tanpa perlu masuk.",
  },
];

/**
 * Split-screen frame for the sign-in, sign-up and invitation pages: an
 * illustrated brand panel on large screens, the form on the right.
 */
export function AuthLayout({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow?: string;
  title?: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <main className="grid min-h-screen bg-stone-100 lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-gradient-to-br from-slate-950 via-brand-950 to-brand-900 p-10 text-white lg:flex lg:flex-col xl:p-14">
        <div className="pointer-events-none absolute -top-32 -left-24 size-96 rounded-full bg-brand-500/20 blur-3xl" />
        <CourtLines className="pointer-events-none absolute -right-40 -bottom-24 w-[46rem] rotate-[-8deg] text-white/[0.07]" />
        <Shuttlecock className="pointer-events-none absolute top-24 right-16 size-24 text-white/90 drop-shadow-xl" />

        <BrandLogo inverted className="relative" />
        <div className="relative my-auto max-w-md py-12">
          <h2 className="text-4xl font-black leading-[1.1] tracking-tight xl:text-5xl">
            Kelola turnamen,
            <br />
            <span className="bg-gradient-to-r from-brand-300 to-accent-300 bg-clip-text text-transparent">
              dari undian sampai juara.
            </span>
          </h2>
          <ul className="mt-10 space-y-5">
            {FEATURES.map((feature) => (
              <li key={feature.title} className="flex gap-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/10 text-brand-300">
                  <feature.icon className="size-5" />
                </span>
                <div>
                  <p className="font-semibold">{feature.title}</p>
                  <p className="mt-0.5 text-sm text-slate-300">
                    {feature.description}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-slate-400">
          © {new Date().getFullYear()} CourtControl
        </p>
      </aside>

      <section className="flex flex-col px-4 py-6 sm:px-8">
        <div className="flex items-center justify-between">
          <BrandLogo className="lg:invisible" />
          <Link
            href="/tournaments"
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-white hover:text-slate-950"
          >
            <ArrowLeft className="size-4" />
            <span className="hidden sm:inline">Turnamen publik</span>
          </Link>
        </div>
        <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">
          {title ? (
            <div className="mb-8">
              {eyebrow ? (
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-700">
                  {eyebrow}
                </p>
              ) : null}
              <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-950">
                {title}
              </h1>
              {description ? (
                <p className="mt-2 text-sm leading-6 text-slate-600">
                  {description}
                </p>
              ) : null}
            </div>
          ) : null}
          {children}
        </div>
      </section>
    </main>
  );
}
