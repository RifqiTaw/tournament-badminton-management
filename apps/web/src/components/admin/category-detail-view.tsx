"use client";

import { updateCategoryRequestSchema } from "@tournament/contracts";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { BracketAdminView } from "@/components/admin/bracket-admin-view";
import { ConfigurationEditor } from "@/components/admin/configuration-editor";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field } from "@/components/admin/form-field";
import { RegistrationsTeams } from "@/components/admin/registrations-teams";
import { StagesWorkspace } from "@/components/admin/stages-workspace";
import { StandingsQualification } from "@/components/admin/standings-qualification";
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
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";

const TABS = [
  "overview",
  "configuration",
  "registrations",
  "stages",
  "standings",
  "bracket",
] as const;

export function CategoryDetailView({ categoryId }: { categoryId: string }) {
  const { api } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get("tab");
  // Controlled and mirrored to ?tab= so a save, a realtime reload or a page refresh
  // keeps the organiser on the tab they were working in.
  const [tab, setTab] = useState<string>(
    TABS.includes(requestedTab as (typeof TABS)[number])
      ? requestedTab!
      : "overview",
  );
  useEffect(() => {
    if (TABS.includes(requestedTab as (typeof TABS)[number]))
      setTab(requestedTab!);
  }, [requestedTab]);
  function changeTab(value: string) {
    setTab(value);
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", value);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }
  const resource = useAdminResource(
    () => adminApi.categories.get(api, categoryId),
    [api, categoryId],
  );
  useRealtimeInvalidation({ scope: "CATEGORY", id: categoryId }, () => {
    void resource.reload();
  });
  const mutation = useAdminMutation();
  const [form, setForm] = useState({
    name: "",
    minTeams: "2",
    maxTeams: "",
    displayOrder: "0",
  });
  useEffect(() => {
    if (resource.data)
      setForm({
        name: resource.data.name,
        minTeams: String(resource.data.minTeams),
        maxTeams: resource.data.maxTeams?.toString() ?? "",
        displayOrder: String(resource.data.displayOrder),
      });
  }, [resource.data]);
  // Only the first load replaces the page; later reloads keep the tabs mounted.
  if (!resource.data)
    return resource.error ? (
      <ErrorState description={errorMessage(resource.error)} />
    ) : (
      <LoadingState label="Loading category…" />
    );
  const category = resource.data;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const parsed = updateCategoryRequestSchema.safeParse({
      name: form.name,
      minTeams: Number(form.minTeams),
      maxTeams: form.maxTeams ? Number(form.maxTeams) : null,
      displayOrder: Number(form.displayOrder),
    });
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(parsed.error.issues[0]?.message ?? "Invalid category"),
          ),
        "",
      );
      return;
    }
    const updated = await mutation.run(
      () => adminApi.categories.update(api, category.id, parsed.data),
      "Category saved.",
    );
    if (updated) resource.setData(updated);
  }

  return (
    <>
      <PageHeading
        eyebrow="Category workspace"
        title={category.name}
        description={`${category.code} · ${category.discipline} · ${category.format.replaceAll("_", " ")}`}
        action={<Badge>{category.status.replaceAll("_", " ")}</Badge>}
      />
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList className="mb-5 h-auto max-w-full flex-wrap justify-start">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="configuration">Configuration</TabsTrigger>
          <TabsTrigger value="registrations">Registrations & teams</TabsTrigger>
          <TabsTrigger value="stages">Stages & draw</TabsTrigger>
          <TabsTrigger value="standings">Standings</TabsTrigger>
          <TabsTrigger value="bracket">Bracket</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
            <Card>
              <CardHeader>
                <CardTitle>Category details</CardTitle>
                <CardDescription>
                  Structure fields lock as the lifecycle advances.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form className="space-y-4" onSubmit={save}>
                  <Field label="Name">
                    <Input
                      value={form.name}
                      onChange={(event) =>
                        setForm({ ...form, name: event.target.value })
                      }
                    />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <Field
                      label="Minimum teams"
                      hint="Confirmed teams needed before the tournament can start. In doubles one pair = one team."
                    >
                      <Input
                        min="2"
                        type="number"
                        value={form.minTeams}
                        onChange={(event) =>
                          setForm({ ...form, minTeams: event.target.value })
                        }
                      />
                    </Field>
                    <Field
                      label="Maximum teams"
                      hint="Confirming stops once this many teams exist. Blank = no limit."
                    >
                      <Input
                        min="2"
                        type="number"
                        value={form.maxTeams}
                        onChange={(event) =>
                          setForm({ ...form, maxTeams: event.target.value })
                        }
                      />
                    </Field>
                    <Field
                      label="Display order"
                      hint="Sort position of this category in lists (0 = first). Does not affect play."
                    >
                      <Input
                        min="0"
                        type="number"
                        value={form.displayOrder}
                        onChange={(event) =>
                          setForm({ ...form, displayOrder: event.target.value })
                        }
                      />
                    </Field>
                  </div>
                  <Feedback error={mutation.error} success={mutation.success} />
                  <Button
                    disabled={
                      mutation.pending ||
                      !["DRAFT", "REGISTRATION"].includes(category.status)
                    }
                  >
                    {mutation.pending ? "Saving…" : "Save category"}
                  </Button>
                </form>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Competition summary</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <Summary
                  label="Confirmed teams"
                  value={category.confirmedTeams}
                />
                <Summary
                  label="Scoring"
                  value={category.formatSummary.scoring}
                />
                <Summary
                  label="Groups"
                  value={category.formatSummary.groupStage ?? "Not used"}
                />
                <Summary
                  label="Knockout"
                  value={category.formatSummary.knockout ?? "Not used"}
                />
                <Button asChild variant="outline" className="w-full">
                  <Link
                    href={`/admin/matches?categoryId=${category.id}&tournamentId=${category.tournamentId}`}
                  >
                    View matches
                  </Link>
                </Button>
                <Button asChild variant="outline" className="w-full">
                  <Link
                    href={`/admin/tournaments/${category.tournamentId}/courts`}
                  >
                    Manage courts
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
        <TabsContent value="configuration">
          <ConfigurationEditor api={api} category={category} />
        </TabsContent>
        <TabsContent value="registrations">
          <RegistrationsTeams api={api} category={category} />
        </TabsContent>
        <TabsContent value="stages">
          <StagesWorkspace api={api} category={category} />
        </TabsContent>
        <TabsContent value="standings">
          <StandingsQualification api={api} categoryId={category.id} />
        </TabsContent>
        <TabsContent value="bracket">
          <BracketAdminView api={api} categoryId={category.id} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function Summary({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
        {label}
      </p>
      <p className="mt-1 text-slate-700">{value}</p>
    </div>
  );
}
