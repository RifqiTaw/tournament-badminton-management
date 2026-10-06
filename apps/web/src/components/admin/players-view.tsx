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
  { value: "ALL", label: "Semua pemain", empty: "Tidak ada pemain yang cocok dengan pencarian ini." },
  { value: "MANAGED", label: "Dikelola komunitas ini", empty: "Komunitas ini belum mengelola pemain." },
  { value: "REGISTERED", label: "Pernah mendaftar", empty: "Belum ada pemain yang mendaftar di turnamen komunitas ini." },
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
          eyebrow="Daftar pemain"
          title="Pemain"
          description="Cari di direktori pemain yang dipakai bersama semua komunitas."
        />
        <EmptyState
          title="Belum memilih komunitas"
          description="Pilih atau buat komunitas sebelum mengelola pemain."
        />
      </>
    );

  const communityName = currentCommunity?.name ?? "komunitas ini";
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
        eyebrow="Daftar pemain"
        title="Pemain"
        description="Satu direktori pemain untuk semua komunitas. Cari dulu sebelum membuat pemain baru: pemain yang dibuat di sini bisa didaftarkan komunitas mana pun, dan setiap komunitas punya catatan pribadinya sendiri."
        action={
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" />
            Pemain baru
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
            aria-label="Cari pemain"
            className="pl-9"
            placeholder="Cari nama"
            value={draft.q}
            onChange={(event) => setDraft({ ...draft, q: event.target.value })}
          />
        </div>
        <Input
          aria-label="Saring klub"
          className="sm:max-w-48"
          placeholder="Klub"
          value={draft.club}
          onChange={(event) => setDraft({ ...draft, club: event.target.value })}
        />
        <Button type="submit" variant="outline">
          Cari
        </Button>
      </form>
      {resource.loading && !resource.data ? (
        <LoadingState label="Memuat pemain…" />
      ) : resource.error ? (
        <ErrorState description={errorMessage(resource.error)} />
      ) : players.length === 0 ? (
        <EmptyState
          title="Pemain tidak ditemukan"
          description={tabs.find((tab) => tab.value === scope)?.empty}
        />
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Pemain</TableHead>
                  <TableHead>Grade</TableHead>
                  <TableHead className="hidden md:table-cell">Klub</TableHead>
                  <TableHead className="hidden lg:table-cell">Lokasi</TableHead>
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
                            Dikelola
                          </Badge>
                        )}
                      </p>
                      {player.displayName && (
                        <p className="text-xs text-slate-500">{player.fullName}</p>
                      )}
                      {/* The club column is hidden on phones, so it rides under the name. */}
                      <p className="mt-0.5 text-xs text-slate-500 md:hidden">{clubText(player.club)}</p>
                    </TableCell>
                    <TableCell>
                      {player.gradeLabel ? (
                        <Badge variant="secondary">{player.gradeLabel}</Badge>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">{clubText(player.club)}</TableCell>
                    <TableCell className="hidden lg:table-cell">
                      {[player.city, player.country].filter(Boolean).join(", ") ||
                        "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setOpenPlayerId(player.id)}
                      >
                        Buka
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {pagination && pagination.totalPages > 1 && (
              <div className="mt-4 flex items-center justify-between text-sm">
                <span className="text-slate-500">
                  Halaman {pagination.page} dari {pagination.totalPages} ·{" "}
                  {pagination.total} pemain
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Sebelumnya
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page >= pagination.totalPages}
                    onClick={() => setPage(page + 1)}
                  >
                    Berikutnya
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
