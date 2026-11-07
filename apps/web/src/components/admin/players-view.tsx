"use client";

import type { PlayerDirectoryScope } from "@tournament/contracts";
import { ArrowUpRight, ClipboardList, Plus, Search, ShieldCheck, Users } from "lucide-react";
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
        <TabsList aria-label="Lingkup pemain" className="scrollbar-none mb-5 flex h-auto w-full max-w-full flex-nowrap justify-start gap-1 overflow-x-auto rounded-2xl border border-white bg-white/80 p-2 shadow-lg shadow-slate-900/5 sm:gap-2">
          {tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} className="group h-auto min-h-11 shrink-0 gap-2 whitespace-nowrap rounded-xl px-4 py-3 font-semibold text-slate-500 hover:bg-brand-50 hover:text-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 data-[state=active]:bg-brand-800 data-[state=active]:text-white data-[state=active]:shadow-md data-[state=active]:shadow-brand-950/20 lg:flex-1 motion-safe:transition-colors">
              {tab.value === "ALL" ? <Users aria-hidden="true" className="size-4" /> : tab.value === "MANAGED" ? <ShieldCheck aria-hidden="true" className="size-4" /> : <ClipboardList aria-hidden="true" className="size-4" />}
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <form
        className="mb-5 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white/80 p-4 shadow-sm sm:flex-row"
        onSubmit={applyFilters}
      >
        <div className="relative flex-1">
          <Search aria-hidden="true" className="absolute left-3 top-3 size-4 text-slate-400" />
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
        <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
            <div className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700"><Users aria-hidden="true" className="size-5" /></span>
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Direktori pemain</h2>
                <p className="mt-1 text-xs text-slate-500">{tabs.find((tab) => tab.value === scope)?.label}</p>
              </div>
            </div>
            <Badge variant="outline" className="bg-white">{pagination?.total ?? players.length} pemain</Badge>
          </div>
          <CardContent className="p-0">
            <Table className="min-w-[420px]">
              <TableHeader className="bg-slate-50/80 text-[11px] uppercase tracking-wider">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-16">No.</TableHead>
                  <TableHead>Pemain</TableHead>
                  <TableHead>Grade</TableHead>
                  <TableHead className="hidden md:table-cell">Klub</TableHead>
                  <TableHead className="hidden lg:table-cell">Lokasi</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {players.map((player, index) => (
                  <TableRow key={player.id} className="hover:bg-brand-50/30">
                    <TableCell><span className="flex min-w-8 items-center justify-center rounded-lg bg-slate-100 px-2 py-1.5 text-xs font-semibold tabular-nums text-slate-500">{((pagination?.page ?? page) - 1) * PAGE_SIZE + index + 1}</span></TableCell>
                    <TableCell className="min-w-48">
                      <p className="flex flex-wrap items-center gap-2 font-semibold leading-relaxed text-slate-900">
                        {player.displayName || player.fullName}
                        {player.isManagedByActingCommunity && (
                          <Badge variant="default" className="gap-1">
                            <ShieldCheck aria-hidden="true" className="size-3" />
                            Dikelola
                          </Badge>
                        )}
                      </p>
                      {player.displayName && (
                        <p className="mt-1 text-xs text-slate-500">{player.fullName}</p>
                      )}
                      {/* The club column is hidden on phones, so it rides under the name. */}
                      <p className="mt-0.5 text-xs text-slate-500 md:hidden">{clubText(player.club)}</p>
                    </TableCell>
                    <TableCell>
                      {player.gradeLabel ? (
                        <Badge variant="secondary" className="border border-slate-200 bg-white px-3 py-1">{player.gradeLabel}</Badge>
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
                        variant="outline"
                        className="min-h-10 gap-2 rounded-xl border-brand-200 bg-white text-brand-800 shadow-sm hover:bg-brand-50"
                        title={`Buka ${player.displayName || player.fullName}`}
                        onClick={() => setOpenPlayerId(player.id)}
                      >
                        Buka
                        <ArrowUpRight aria-hidden="true" className="size-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {pagination && pagination.totalPages > 1 && (
              <div className="flex flex-col gap-3 border-t border-slate-100 bg-slate-50/50 p-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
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
