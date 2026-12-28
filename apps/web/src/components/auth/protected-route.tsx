"use client";

import { LoaderCircle } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

import { useAuth } from "./auth-provider";

export function ProtectedRoute({
  requireCommunityAdmin,
  skeleton,
  children,
}: {
  requireCommunityAdmin?: boolean;
  /** The shape of the page to come, shown while access is being checked. */
  skeleton?: ReactNode;
  children: ReactNode;
}) {
  const { status, waitingForServer, communities, communitiesStatus } = useAuth();

  if (status === "loading")
    return (
      <CheckingAccess
        label={waitingForServer ? "Server belum bisa dihubungi. Mencoba lagi…" : "Memulihkan sesi…"}
        skeleton={skeleton}
      />
    );
  if (status === "anonymous") {
    return (
      <AccessMessage
        title="Perlu masuk dulu"
        description="Halaman ini hanya untuk panitia turnamen yang sudah masuk."
        action="Masuk"
        href="/login"
      />
    );
  }
  if (requireCommunityAdmin) {
    if (communitiesStatus !== "ready")
      return <CheckingAccess label="Memuat komunitas Anda…" skeleton={skeleton} />;
    const hasAdminCommunity = communities.some(
      (community) => community.role === "OWNER" || community.role === "ADMIN",
    );
    if (!hasAdminCommunity) {
      return (
        <AccessMessage
          title="Belum jadi admin komunitas"
          description="Anda perlu menjadi pemilik atau admin sebuah komunitas untuk membuka halaman admin. Buat atau gabung ke komunitas untuk melanjutkan."
          action="Ke halaman komunitas"
          href="/communities"
        />
      );
    }
  }
  return children;
}

/** A full page from the first paint, with what is being waited for said on top of it. */
function CheckingAccess({ label, skeleton }: { label: string; skeleton: ReactNode }) {
  return (
    <div className="min-h-screen" aria-busy="true">
      <div aria-hidden="true">{skeleton}</div>
      {/* Floats above the page, so a longer message never moves anything. */}
      <p
        role="status"
        className="fixed bottom-24 left-1/2 z-50 flex w-max max-w-[90vw] -translate-x-1/2 items-center gap-2.5 rounded-full border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-lg"
      >
        <LoaderCircle aria-hidden="true" className="size-4 shrink-0 text-brand-700 motion-safe:animate-spin" />
        {label}
      </p>
    </div>
  );
}

function AccessMessage({
  title,
  description,
  action,
  href,
}: {
  title: string;
  description: string;
  action: string;
  href: string;
}) {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild className="w-full">
            <Link href={href}>{action}</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
