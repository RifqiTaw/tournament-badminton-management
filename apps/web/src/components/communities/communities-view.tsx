"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  createCommunityRequestSchema,
  type CreateCommunityRequest,
} from "@tournament/contracts";
import {
  ArrowRight,
  Building2,
  ClipboardList,
  LayoutDashboard,
  Plus,
  ShieldCheck,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { CourtLines } from "@/components/public/court-art";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { communitiesApi } from "@/lib/api/communities";
import { scorerApi } from "@/lib/api/scorer";
import { communityRoleLabel } from "@/lib/labels";

import { CommunityAvatar } from "./community-avatar";

export function CommunitiesView() {
  const {
    api,
    user,
    communities,
    canCreateCommunity,
    communitiesStatus,
    currentCommunityId,
    setCurrentCommunityId,
  } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const scorerCourts = useAdminResource(
    () => scorerApi.courts(api).then((result) => result.data),
    [api],
  );

  function switchTo(communityId: string) {
    setCurrentCommunityId(communityId);
    router.push("/admin");
  }

  const courtCount = (scorerCourts.data ?? []).reduce(
    (total, tournament) => total + tournament.courts.length,
    0,
  );
  const managedCount = communities.filter(
    (community) => community.role === "OWNER" || community.role === "ADMIN",
  ).length;
  const firstName = user?.fullName.trim().split(/\s+/)[0];
  const stats = [
    { label: "Komunitas", value: communities.length, icon: Building2 },
    { label: "Anda kelola", value: managedCount, icon: ShieldCheck },
    { label: "Lapangan aktif", value: courtCount, icon: ClipboardList },
  ];

  return (
    <>
      <section className="relative mb-8 overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-brand-950 to-brand-900 text-white shadow-xl shadow-brand-950/20">
        <div className="pointer-events-none absolute -top-28 -left-20 size-72 rounded-full bg-brand-500/20 blur-3xl" />
        <CourtLines className="pointer-events-none absolute -right-24 -bottom-20 w-[36rem] rotate-[-8deg] text-white/[0.07]" />
        <div className="relative grid gap-8 p-6 sm:p-10 lg:grid-cols-[1.3fr_1fr] lg:items-end">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-300">
              Ruang kerja
            </p>
            <h1 className="mt-3 text-3xl font-black tracking-tight sm:text-4xl">
              {firstName ? `Halo, ${firstName}!` : "Komunitas"}
            </h1>
            <p className="mt-3 max-w-lg text-sm leading-6 text-slate-300 sm:text-base">
              Semua komunitas tempat Anda bergabung, beserta peran Anda di
              masing-masing. Masuk ke salah satunya untuk mengelola turnamen.
            </p>
            {canCreateCommunity && (
              <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger asChild>
                  <Button className="mt-6 h-11 rounded-full bg-accent-400 px-5 font-bold text-slate-950 hover:bg-accent-300">
                    <Plus className="size-4" />
                    Buat komunitas
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Buat komunitas</DialogTitle>
                    <DialogDescription>
                      Anda langsung menjadi pemiliknya.
                    </DialogDescription>
                  </DialogHeader>
                  <CreateCommunityForm
                    onCreated={(id) => {
                      setOpen(false);
                      switchTo(id);
                    }}
                  />
                </DialogContent>
              </Dialog>
            )}
          </div>
          <dl className="grid grid-cols-3 gap-3">
            {stats.map((stat) => (
              <div
                key={stat.label}
                className="rounded-2xl border border-white/10 bg-white/10 p-4 backdrop-blur"
              >
                <stat.icon className="size-5 text-brand-300" />
                <dd className="mt-3 text-2xl font-black sm:text-3xl">
                  {communitiesStatus === "ready" ? stat.value : "–"}
                </dd>
                <dt className="text-xs text-slate-300">{stat.label}</dt>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {courtCount > 0 && (
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-accent-300 bg-accent-100 p-5">
          <div className="flex items-center gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-400 text-slate-950">
              <ClipboardList className="size-5" />
            </span>
            <div>
              <p className="font-bold text-slate-950">
                Wasit
              </p>
              <p className="text-sm text-slate-700">
                Pilih lapangan di HP wasit, lalu tekan Mulai saat pertandingan
                berikutnya siap.
              </p>
            </div>
          </div>
          <Button
            asChild
            className="rounded-full bg-slate-950 hover:bg-slate-800"
          >
            <Link href="/scorer">
              Ke halaman wasit
              <ArrowRight className="size-4" />
            </Link>
          </Button>
        </div>
      )}

      <div className="mb-5 flex items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-700">
            Keanggotaan
          </p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
            Komunitas Anda
          </h2>
        </div>
      </div>

      {communitiesStatus !== "ready" ? (
        <div
          className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3"
          aria-label="Memuat komunitas Anda…"
        >
          {[0, 1, 2].map((key) => (
            <div
              key={key}
              className="h-52 animate-pulse rounded-3xl border border-slate-200 bg-white"
            />
          ))}
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {communities.map((community) => {
            const current = community.id === currentCommunityId;
            return (
              <article
                key={community.id}
                className={`flex flex-col rounded-3xl border bg-white p-5 shadow-sm transition-shadow hover:shadow-lg hover:shadow-brand-900/5 ${current ? "border-brand-300 ring-2 ring-brand-500/30" : "border-slate-200"}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <CommunityAvatar name={community.name} />
                  <Badge variant={ROLE_BADGE[community.role]}>
                    {communityRoleLabel[community.role]}
                  </Badge>
                </div>
                <h3 className="mt-4 text-lg font-bold leading-snug tracking-tight text-slate-950">
                  {community.name}
                </h3>
                <p className="text-sm text-slate-500">/{community.slug}</p>
                {current ? (
                  <p className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-800">
                    <span className="size-1.5 rounded-full bg-brand-500" />
                    Sedang dipakai
                  </p>
                ) : null}
                <div className="mt-auto flex gap-2 pt-5">
                  <Button
                    size="sm"
                    className="flex-1 rounded-full"
                    onClick={() => switchTo(community.id)}
                  >
                    <LayoutDashboard className="size-4" />
                    {current ? "Lanjut ke dasbor" : "Masuk ke sini"}
                  </Button>
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className="rounded-full"
                  >
                    <Link href={`/communities/${community.id}`}>
                      <Users className="size-4" />
                      Anggota
                    </Link>
                  </Button>
                </div>
              </article>
            );
          })}
          {canCreateCommunity ? (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="group flex min-h-52 cursor-pointer flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-slate-300 bg-white/50 p-5 text-center transition-colors hover:border-brand-400 hover:bg-brand-50/50"
            >
              <span className="grid size-12 place-items-center rounded-2xl bg-slate-100 text-slate-500 transition-colors group-hover:bg-brand-600 group-hover:text-white">
                <Plus className="size-6" />
              </span>
              <span>
                <span className="block font-semibold text-slate-900">
                  {communities.length === 0
                    ? "Belum ada komunitas"
                    : "Komunitas baru"}
                </span>
                <span className="mt-1 block text-sm text-slate-500">
                  {communities.length === 0
                    ? "Buat komunitas pertama Anda untuk mulai mengelola turnamen."
                    : "Kelola turnamen untuk klub atau acara lain."}
                </span>
              </span>
            </button>
          ) : communities.length === 0 ? (
            <p className="rounded-3xl border-2 border-dashed border-slate-300 bg-white/50 p-5 text-sm leading-6 text-slate-500">
              Belum ada komunitas. Minta pengelola aplikasi mengundang alamat email Anda.
            </p>
          ) : null}
        </div>
      )}
    </>
  );
}

const ROLE_BADGE = {
  OWNER: "default",
  ADMIN: "secondary",
  MEMBER: "outline",
} as const;

function CreateCommunityForm({
  onCreated,
}: {
  onCreated: (communityId: string) => void;
}) {
  const { api, refreshCommunities } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<CreateCommunityRequest>({
    resolver: zodResolver(createCommunityRequestSchema),
    defaultValues: { name: "", slug: "" },
  });

  async function onSubmit(values: CreateCommunityRequest) {
    setError(null);
    try {
      const created = await communitiesApi.create(api, values);
      await refreshCommunities();
      onCreated(created.id);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return (
    <Form {...form}>
      <form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)}>
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Nama</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  onChange={(event) => {
                    field.onChange(event);
                    if (!form.formState.dirtyFields.slug)
                      form.setValue(
                        "slug",
                        event.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, "-")
                          .replace(/^-|-$/g, ""),
                      );
                  }}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="slug"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Alamat (slug)</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {error && (
          <p
            role="alert"
            className="rounded-lg bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        <Button
          className="w-full"
          disabled={form.formState.isSubmitting}
          type="submit"
        >
          {form.formState.isSubmitting ? "Membuat…" : "Buat komunitas"}
        </Button>
      </form>
    </Form>
  );
}
