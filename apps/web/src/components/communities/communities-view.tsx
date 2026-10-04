"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  createCommunityRequestSchema,
  type CreateCommunityRequest,
} from "@tournament/contracts";
import { ClipboardList, Plus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { EmptyState } from "@/components/ui/states";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { communitiesApi } from "@/lib/api/communities";
import { scorerApi } from "@/lib/api/scorer";
import { communityRoleLabel } from "@/lib/labels";

export function CommunitiesView() {
  const {
    api,
    communities,
    communitiesStatus,
    currentCommunityId,
    setCurrentCommunityId,
  } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const assignedMatches = useAdminResource(
    () => scorerApi.assigned(api).then((result) => result.data),
    [api],
  );

  function switchTo(communityId: string) {
    setCurrentCommunityId(communityId);
    router.push("/admin");
  }

  return (
    <>
      <PageHeading
        eyebrow="Ruang kerja"
        title="Komunitas"
        description="Semua komunitas tempat Anda bergabung, beserta peran Anda di masing-masing. Masuk ke salah satunya untuk mengelola turnamen, atau buat komunitas baru."
        action={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button>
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
        }
      />
      {assignedMatches.data && assignedMatches.data.length > 0 && (
        <Card className="mb-6 border-emerald-200 bg-emerald-50">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
            <div>
              <p className="font-semibold text-emerald-900">
                Anda ditugaskan di {assignedMatches.data.length} pertandingan
              </p>
              <p className="text-sm text-emerald-700">
                Buka halaman pencatat skor untuk mulai atau melanjutkan
                pencatatan hasil.
              </p>
            </div>
            <Button asChild>
              <Link href="/scorer">
                <ClipboardList className="size-4" />
                Ke halaman pencatat skor
              </Link>
            </Button>
          </CardContent>
        </Card>
      )}
      {communitiesStatus !== "ready" ? (
        <p className="text-sm text-slate-500">Memuat komunitas Anda…</p>
      ) : communities.length === 0 ? (
        <EmptyState
          title="Belum ada komunitas"
          description="Buat komunitas pertama Anda untuk mulai mengelola turnamen."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {communities.map((community) => (
            <Card key={community.id}>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle>{community.name}</CardTitle>
                  <Badge
                    variant={
                      community.role === "OWNER"
                        ? "default"
                        : community.role === "ADMIN"
                          ? "secondary"
                          : "outline"
                    }
                  >
                    {communityRoleLabel[community.role]}
                  </Badge>
                </div>
                <CardDescription>{community.slug}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => switchTo(community.id)}>
                  {community.id === currentCommunityId
                    ? "Sedang dipakai"
                    : "Masuk ke sini"}
                </Button>
                <Button asChild size="sm" variant="outline">
                  <Link href={`/communities/${community.id}`}>
                    <Users className="size-4" />
                    Anggota
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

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
