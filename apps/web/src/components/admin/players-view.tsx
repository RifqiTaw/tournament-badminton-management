"use client";

import {
  createPlayerRequestSchema,
  updatePlayerRequestSchema,
  type PlayerAdmin,
} from "@tournament/contracts";
import { Pencil, Plus, Search } from "lucide-react";
import { useState } from "react";

import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";

const emptyForm = {
  fullName: "",
  displayName: "",
  gender: "",
  birthDate: "",
  club: "",
  city: "",
  country: "",
  contactEmail: "",
  contactPhone: "",
};

export function PlayersView() {
  const { api, currentCommunityId } = useAuth();
  const [query, setQuery] = useState("");
  const resource = useAdminResource(
    () =>
      currentCommunityId
        ? adminApi.players
            .list(
              api,
              query
                ? { communityId: currentCommunityId, q: query }
                : { communityId: currentCommunityId },
            )
            .then((result) => result.data)
        : Promise.resolve([]),
    [api, currentCommunityId, query],
  );
  const [editing, setEditing] = useState<PlayerAdmin | null>(null);
  const [open, setOpen] = useState(false);

  if (!currentCommunityId)
    return (
      <>
        <PageHeading
          eyebrow="Roster"
          title="Players"
          description="Create and maintain the player records used by singles and doubles registrations."
        />
        <EmptyState
          title="No community selected"
          description="Choose or create a community before managing players."
        />
      </>
    );

  return (
    <>
      <PageHeading
        eyebrow="Roster"
        title="Players"
        description="Create and maintain the player records used by singles and doubles registrations."
        action={
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            <Plus className="size-4" />
            New player
          </Button>
        }
      />
      <div className="relative mb-5 max-w-md">
        <Search className="absolute left-3 top-3 size-4 text-slate-400" />
        <Input
          className="pl-9"
          placeholder="Search by name or club"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {resource.loading ? (
        <LoadingState label="Loading players…" />
      ) : resource.error ? (
        <ErrorState description={errorMessage(resource.error)} />
      ) : resource.data?.length === 0 ? (
        <EmptyState title="No players found" />
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Player</TableHead>
                  <TableHead>Club / city</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {resource.data?.map((player) => (
                  <TableRow key={player.id}>
                    <TableCell>
                      <p className="font-semibold">
                        {player.displayName || player.fullName}
                      </p>
                      <p className="text-xs text-slate-500">
                        {player.fullName}
                      </p>
                    </TableCell>
                    <TableCell>
                      {player.club ?? "—"}
                      <p className="text-xs text-slate-500">
                        {[player.city, player.country]
                          .filter(Boolean)
                          .join(", ") || "Location not set"}
                      </p>
                    </TableCell>
                    <TableCell>
                      <p>{player.contactEmail ?? "—"}</p>
                      <p className="text-xs text-slate-500">
                        {player.contactPhone}
                      </p>
                    </TableCell>
                    <TableCell>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditing(player);
                          setOpen(true);
                        }}
                      >
                        <Pencil className="size-4" />
                        Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      <PlayerDialog
        key={editing?.id ?? "new"}
        open={open}
        onOpenChange={setOpen}
        player={editing}
        communityId={currentCommunityId}
        onSaved={(player) =>
          resource.setData(
            editing
              ? (resource.data ?? []).map((item) =>
                  item.id === player.id ? player : item,
                )
              : [...(resource.data ?? []), player],
          )
        }
      />
    </>
  );
}

function PlayerDialog({
  open,
  onOpenChange,
  player,
  communityId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  player: PlayerAdmin | null;
  communityId: string;
  onSaved: (player: PlayerAdmin) => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const initial = player
    ? {
        fullName: player.fullName,
        displayName: player.displayName ?? "",
        gender: player.gender ?? "",
        birthDate: player.birthDate ?? "",
        club: player.club ?? "",
        city: player.city ?? "",
        country: player.country ?? "",
        contactEmail: player.contactEmail ?? "",
        contactPhone: player.contactPhone ?? "",
      }
    : emptyForm;
  const [form, setForm] = useState(initial);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const body = Object.fromEntries(
      Object.entries(form).filter(([, value]) => value !== ""),
    );
    const parsed = player
      ? updatePlayerRequestSchema.safeParse(body)
      : createPlayerRequestSchema.safeParse({ ...body, communityId });
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(parsed.error.issues[0]?.message ?? "Invalid player"),
          ),
        "",
      );
      return;
    }
    const saved = await mutation.run(
      () =>
        player
          ? adminApi.players.update(api, player.id, parsed.data)
          : adminApi.players.create(
              api,
              createPlayerRequestSchema.parse(parsed.data),
            ),
      player ? "Player updated." : "Player created.",
    );
    if (saved) {
      onSaved(saved);
      onOpenChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{player ? "Edit player" : "Create player"}</DialogTitle>
          <DialogDescription>
            Contact information remains on the protected admin surface.
          </DialogDescription>
        </DialogHeader>
        <form
          className="max-h-[70vh] space-y-4 overflow-y-auto px-1"
          onSubmit={submit}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name">
              <Input
                value={form.fullName}
                onChange={(event) =>
                  setForm({ ...form, fullName: event.target.value })
                }
              />
            </Field>
            <Field label="Display name">
              <Input
                value={form.displayName}
                onChange={(event) =>
                  setForm({ ...form, displayName: event.target.value })
                }
              />
            </Field>
            <Field label="Gender">
              <select
                className={selectClassName}
                value={form.gender}
                onChange={(event) =>
                  setForm({ ...form, gender: event.target.value })
                }
              >
                <option value="">Not set</option>
                <option value="MALE">Male</option>
                <option value="FEMALE">Female</option>
                <option value="OTHER">Other</option>
              </select>
            </Field>
            <Field label="Birth date">
              <Input
                type="date"
                value={form.birthDate}
                onChange={(event) =>
                  setForm({ ...form, birthDate: event.target.value })
                }
              />
            </Field>
            <Field label="Club">
              <Input
                value={form.club}
                onChange={(event) =>
                  setForm({ ...form, club: event.target.value })
                }
              />
            </Field>
            <Field label="City">
              <Input
                value={form.city}
                onChange={(event) =>
                  setForm({ ...form, city: event.target.value })
                }
              />
            </Field>
            <Field label="Country">
              <Input
                value={form.country}
                onChange={(event) =>
                  setForm({ ...form, country: event.target.value })
                }
              />
            </Field>
            <Field label="Email">
              <Input
                type="email"
                value={form.contactEmail}
                onChange={(event) =>
                  setForm({ ...form, contactEmail: event.target.value })
                }
              />
            </Field>
            <Field label="Phone">
              <Input
                value={form.contactPhone}
                onChange={(event) =>
                  setForm({ ...form, contactPhone: event.target.value })
                }
              />
            </Field>
          </div>
          <Feedback error={mutation.error} success={mutation.success} />
          <Button className="w-full" disabled={mutation.pending}>
            {mutation.pending ? "Saving…" : "Save player"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
