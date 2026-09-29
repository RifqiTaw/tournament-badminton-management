"use client";

import type { PlayerDirectoryScope } from "@tournament/contracts";
import { Plus, Search } from "lucide-react";
import { useState, type FormEvent } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { PlayerDetailDialog } from "@/components/admin/player-detail-dialog";
import { CreatePlayerDialog, clubText } from "@/components/admin/player-directory";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";

const PAGE_SIZE = 20;

const tabs: { value: PlayerDirectoryScope; label: string; empty: string }[] = [
  { value: "ALL", label: "Master directory", empty: "No master players match this search." },
  { value: "MANAGED", label: "Managed by this community", empty: "This community does not manage any players yet." },
  { value: "REGISTERED", label: "Previously registered", empty: "No player has registered in this community's tournaments yet." },
];

/**
 * The global master player directory, seen from the acting community. Players are not
 * owned by a community: "Managed" means this community stewards the shared identity,
 * "Previously registered" means the player entered one of this community's tournaments.
 */
export function PlayersView() {
  const { api, currentCommunityId, currentCommunity } = useAuth();
  const [scope, setScope] = useState<PlayerDirectoryScope>("ALL");
  const [draft, setDraft] = useState({ q: "", club: "" });
  const [filters, setFilters] = useState({ q: "", club: "" });
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [openPlayerId, setOpenPlayerId] = useState<string | null>(null);
  const resource = useAdminResource(
    () =>
      currentCommunityId
        ? adminApi.players.search(api, {
            communityId: currentCommunityId,
            scope,
            page,
            pageSize: PAGE_SIZE,
            ...(filters.q ? { q: filters.q } : {}),
            ...(filters.club ? { club: filters.club } : {}),
          })
        : Promise.resolve(null),
    [api, currentCommunityId, scope, page, filters.q, filters.club],
  );

  if (!currentCommunityId)
    return (
      <>
        <PageHeading
          eyebrow="Roster"
          title="Players"
          description="Search the master player directory shared by every community."
        />
        <EmptyState
          title="No community selected"
          description="Choose or create a community before managing players."
        />
      </>
    );

  const communityName = currentCommunity?.name ?? "this community";
  const pagination = resource.data?.meta.pagination;
  const players = resource.data?.data ?? [];

  function applyFilters(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setFilters({ q: draft.q.trim(), club: draft.club.trim() });
  }

  return (
    <>
      <PageHeading
        eyebrow="Roster"
        title="Players"
        description="One master directory shared by every community. Search before creating: a player created here can be registered by any community, and each community keeps its own private notes."
        action={
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" />
            New player
          </Button>
        }
      />
      <Tabs
        value={scope}
        onValueChange={(value) => {
          setScope(value as PlayerDirectoryScope);
          setPage(1);
        }}
      >
        <TabsList className="mb-4 h-auto flex-wrap justify-start">
          {tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <form
        className="mb-5 flex max-w-2xl flex-col gap-2 sm:flex-row"
        onSubmit={applyFilters}
      >
        <div className="relative flex-1">
          <Search className="absolute left-3 top-3 size-4 text-slate-400" />
          <Input
            aria-label="Search players"
            className="pl-9"
            placeholder="Search by name"
            value={draft.q}
            onChange={(event) => setDraft({ ...draft, q: event.target.value })}
          />
        </div>
        <Input
          aria-label="Filter by club"
          className="sm:max-w-48"
          placeholder="Club"
          value={draft.club}
          onChange={(event) => setDraft({ ...draft, club: event.target.value })}
        />
        <Button type="submit" variant="outline">
          Search
        </Button>
      </form>
      {resource.loading && !resource.data ? (
        <LoadingState label="Loading players…" />
      ) : resource.error ? (
        <ErrorState description={errorMessage(resource.error)} />
      ) : players.length === 0 ? (
        <EmptyState
          title="No players found"
          description={tabs.find((tab) => tab.value === scope)?.empty}
        />
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Player</TableHead>
                  <TableHead>Grade</TableHead>
                  <TableHead>Club</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {players.map((player) => (
                  <TableRow key={player.id}>
                    <TableCell>
                      <p className="font-semibold">
                        {player.displayName || player.fullName}
                        {player.isManagedByActingCommunity && (
                          <Badge variant="outline" className="ml-2">
                            Managed
                          </Badge>
                        )}
                      </p>
                      {player.displayName && (
                        <p className="text-xs text-slate-500">{player.fullName}</p>
                      )}
                    </TableCell>
                    <TableCell>
                      {player.gradeLabel ? (
                        <Badge variant="secondary">{player.gradeLabel}</Badge>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>{clubText(player.club)}</TableCell>
                    <TableCell>
                      {[player.city, player.country].filter(Boolean).join(", ") ||
                        "—"}
                    </TableCell>
                    <TableCell>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setOpenPlayerId(player.id)}
                      >
                        Open
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {pagination && pagination.totalPages > 1 && (
              <div className="mt-4 flex items-center justify-between text-sm">
                <span className="text-slate-500">
                  Page {pagination.page} of {pagination.totalPages} ·{" "}
                  {pagination.total} players
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page >= pagination.totalPages}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      <CreatePlayerDialog
        api={api}
        communityId={currentCommunityId}
        communityName={communityName}
        open={creating}
        onOpenChange={setCreating}
        initialName={draft.q}
        onCreated={(player) => {
          void resource.reload();
          setOpenPlayerId(player.id);
        }}
        onUseExisting={(player) => setOpenPlayerId(player.id)}
      />
      <PlayerDetailDialog
        api={api}
        communityId={currentCommunityId}
        communityName={communityName}
        playerId={openPlayerId}
        onOpenChange={(open) => {
          if (!open) setOpenPlayerId(null);
        }}
        onChanged={() => void resource.reload()}
      />
    </>
  );
}
