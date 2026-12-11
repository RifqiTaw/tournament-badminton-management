"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { LoadingState } from "@/components/ui/states";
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
  children,
}: {
  requireCommunityAdmin?: boolean;
  children: ReactNode;
}) {
  const { status, waitingForServer, communities, communitiesStatus } = useAuth();

  if (status === "loading")
    return (
      <main className="mx-auto max-w-xl p-6">
        <LoadingState label={waitingForServer ? "Server belum bisa dihubungi. Mencoba lagi…" : "Memulihkan sesi…"} />
      </main>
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
      return (
        <main className="mx-auto max-w-xl p-6">
          <LoadingState label="Memuat komunitas Anda…" />
        </main>
      );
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
