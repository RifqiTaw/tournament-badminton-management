"use client";

import {
  createCourtRequestSchema,
  updateCourtRequestSchema,
  type Court,
} from "@tournament/contracts";
import { Plus } from "lucide-react";
import { useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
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
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";

export function CourtsView({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(
    () => adminApi.courts.list(api, tournamentId).then((result) => result.data),
    [api, tournamentId],
  );
  const mutation = useAdminMutation();
  const [name, setName] = useState("");
  const [displayOrder, setDisplayOrder] = useState("0");
  if (resource.loading) return <LoadingState label="Loading courts…" />;
  if (resource.error)
    return <ErrorState description={errorMessage(resource.error)} />;

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createCourtRequestSchema.safeParse({
      name: name.trim(),
      displayOrder: Number(displayOrder),
    });
    if (!parsed.success) {
      await mutation.run(
        () => Promise.reject(new Error(courtIssue(parsed.error.issues[0]))),
        "",
      );
      return;
    }
    const created = await mutation.run(
      () => adminApi.courts.create(api, tournamentId, parsed.data),
      "Court created.",
    );
    if (created) {
      resource.setData([...(resource.data ?? []), created]);
      setName("");
      setDisplayOrder(String(created.displayOrder + 1));
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="Tournament operations"
        title="Courts"
        description="Manage court availability and display order. Scheduling conflicts remain enforced by the API and database."
      />
      <Card className="mb-5">
        <CardHeader>
          <CardTitle>Add court</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={create}
          >
            <div className="flex-1">
              <Field label="Court name">
                <Input
                  placeholder={`Court ${(resource.data?.length ?? 0) + 1}`}
                  required
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
            </div>
            <div className="w-full sm:w-36">
              <Field label="Display order">
                <Input
                  min="0"
                  type="number"
                  value={displayOrder}
                  onChange={(event) => setDisplayOrder(event.target.value)}
                />
              </Field>
            </div>
            <Button disabled={mutation.pending || name.trim() === ""}>
              <Plus className="size-4" />
              Add court
            </Button>
          </form>
          <div className="mt-3">
            <Feedback error={mutation.error} success={mutation.success} />
          </div>
        </CardContent>
      </Card>
      {resource.data?.length === 0 ? (
        <EmptyState title="No courts" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {resource.data?.map((court) => (
            <CourtCard
              key={court.id}
              court={court}
              pending={mutation.pending}
              onUpdate={async (body) => {
                const updated = await mutation.run(
                  () => adminApi.courts.update(api, court.id, body),
                  "Court updated.",
                );
                if (updated)
                  resource.setData(
                    (resource.data ?? []).map((item) =>
                      item.id === court.id ? updated : item,
                    ),
                  );
              }}
              onDelete={async () => {
                const result = await mutation.run(
                  () => adminApi.courts.remove(api, court.id),
                  "Court removed.",
                );
                if (result)
                  resource.setData(
                    (resource.data ?? []).filter(
                      (item) => item.id !== court.id,
                    ),
                  );
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}

function CourtCard({
  court,
  pending,
  onUpdate,
  onDelete,
}: {
  court: Court;
  pending: boolean;
  onUpdate: (body: {
    name?: string;
    displayOrder?: number;
    status?: Court["status"];
  }) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [name, setName] = useState(court.name);
  const [order, setOrder] = useState(String(court.displayOrder));
  const [status, setStatus] = useState(court.status);
  const [invalid, setInvalid] = useState<string | null>(null);
  async function save() {
    setInvalid(null);
    const parsed = updateCourtRequestSchema.safeParse({
      name: name.trim(),
      displayOrder: Number(order),
      status,
    });
    if (parsed.success) await onUpdate(parsed.data);
    else setInvalid(courtIssue(parsed.error.issues[0]));
  }
  return (
    <Card>
      <CardHeader>
        <div className="flex justify-between gap-2">
          <CardTitle>{court.name}</CardTitle>
          <Badge variant="outline">{court.status.replaceAll("_", " ")}</Badge>
        </div>
        <CardDescription>Order {court.displayOrder}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field label="Name">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Order">
            <Input
              type="number"
              value={order}
              onChange={(event) => setOrder(event.target.value)}
            />
          </Field>
          <Field label="Status">
            <select
              className={selectClassName}
              value={status}
              onChange={(event) =>
                setStatus(event.target.value as Court["status"])
              }
            >
              <option value="AVAILABLE">Available</option>
              <option value="IN_USE">In use</option>
              <option value="UNAVAILABLE">Unavailable</option>
            </select>
          </Field>
        </div>
        <Feedback error={invalid} />
        <div className="flex gap-2">
          <Button size="sm" disabled={pending} onClick={() => void save()}>
            Save
          </Button>
          <ConfirmAction
            label="Delete"
            title="Delete court?"
            description="Deletion is refused while a non-terminal match references this court."
            variant="destructive"
            pending={pending}
            onConfirm={onDelete}
          />
        </div>
      </CardContent>
    </Card>
  );
}

/** Turns a schema issue into a sentence that names the field instead of a bare "Must not be blank". */
function courtIssue(
  issue: { path: PropertyKey[]; message: string } | undefined,
) {
  if (!issue) return "Invalid court.";
  if (issue.path[0] === "name")
    return "Court name is required (max 60 characters).";
  if (issue.path[0] === "displayOrder")
    return "Display order must be a whole number of 0 or more.";
  return issue.message;
}
