import {
  MAX_TOURNAMENT_LOGOS,
  type TournamentLogo,
  type TournamentLogoRef,
  type UploadTournamentLogoRequest,
} from '@tournament/contracts';
import { tournamentLogos, tournaments, type Transaction } from '@tournament/database';
import { and, asc, eq } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { fail } from './errors.js';
import { writeAudit } from './persistence.js';
import { getMembershipRole, resolveCommunityId } from './tenant-access.js';

const SIGNATURES: Record<string, readonly number[]> = {
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpeg: [0xff, 0xd8, 0xff],
};

/** The bytes must be what the data URL says: its type is only the sender's word. */
function assertPicture(dataUrl: string) {
  const [, type, base64] = /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl) ?? [];
  const bytes = Buffer.from(base64 ?? '', 'base64');
  const signature = SIGNATURES[type ?? ''];
  if (!signature?.every((byte, index) => bytes[index] === byte)) {
    fail('VALIDATION_FAILED', 'Berkas ini bukan gambar PNG atau JPG yang valid.');
  }
}

/** A tournament's logos for the waiting screen of its court monitors. */
export function createTournamentLogoService(context: ApplicationContext) {
  /** Locks the tournament, so two admins at once cannot pass the limit or share a position. */
  async function lockedRows(transaction: Transaction, tournamentId: string) {
    const [tournament] = await transaction.select({ id: tournaments.id }).from(tournaments).where(eq(tournaments.id, tournamentId)).for('update');
    if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    return transaction
      .select({ id: tournamentLogos.id, name: tournamentLogos.name, position: tournamentLogos.position })
      .from(tournamentLogos)
      .where(eq(tournamentLogos.tournamentId, tournamentId))
      .orderBy(asc(tournamentLogos.position));
  }

  const audit = (transaction: Transaction, tournamentId: string, actor: Principal, before: string[], after: string[], requestId?: string) =>
    writeAudit(context, transaction, actor, {
      action: 'TOURNAMENT_LOGOS',
      entityType: 'TOURNAMENT',
      entityId: tournamentId,
      tournamentId,
      beforeState: { logos: before },
      afterState: { logos: after },
      ...(requestId ? { requestId } : {}),
    });

  function list(tournamentId: string): Promise<TournamentLogo[]> {
    return context.db
      .select({ id: tournamentLogos.id, name: tournamentLogos.name, dataUrl: tournamentLogos.dataUrl })
      .from(tournamentLogos)
      .where(eq(tournamentLogos.tournamentId, tournamentId))
      .orderBy(asc(tournamentLogos.position));
  }

  async function assertMember(principal: Principal, tournamentId: string) {
    const communityId = await resolveCommunityId(context.db, 'tournament', tournamentId);
    const role = communityId === undefined ? undefined : await getMembershipRole(context.db, principal.id, communityId);
    if (role === undefined) fail('FORBIDDEN', 'Akun ini bukan anggota komunitas penyelenggara turnamen ini');
  }

  return {
    list,

    async upload(tournamentId: string, input: UploadTournamentLogoRequest, actor: Principal, requestId?: string) {
      assertPicture(input.dataUrl);
      await context.db.transaction(async (transaction) => {
        const rows = await lockedRows(transaction, tournamentId);
        if (rows.length >= MAX_TOURNAMENT_LOGOS) fail('VALIDATION_FAILED', `Paling banyak ${MAX_TOURNAMENT_LOGOS} logo. Hapus salah satu dulu.`);
        await transaction.insert(tournamentLogos).values({
          id: context.id(),
          tournamentId,
          position: (rows.at(-1)?.position ?? -1) + 1,
          name: input.name,
          dataUrl: input.dataUrl,
        });
        const names = rows.map((row) => row.name);
        await audit(transaction, tournamentId, actor, names, [...names, input.name], requestId);
      });
      await context.realtime.tournamentChanged(tournamentId);
      return list(tournamentId);
    },

    async order(tournamentId: string, ids: readonly string[], actor: Principal, requestId?: string) {
      await context.db.transaction(async (transaction) => {
        const rows = await lockedRows(transaction, tournamentId);
        const sorted = ids.map((id) => rows.find((row) => row.id === id));
        if (new Set(ids).size !== rows.length || ids.length !== rows.length || sorted.includes(undefined)) {
          fail('VALIDATION_FAILED', 'Daftar logo sudah berubah. Muat ulang halaman lalu coba lagi.');
        }
        for (const [position, id] of ids.entries()) {
          await transaction.update(tournamentLogos).set({ position }).where(eq(tournamentLogos.id, id));
        }
        await audit(transaction, tournamentId, actor, rows.map((row) => row.name), sorted.map((row) => row!.name), requestId);
      });
      await context.realtime.tournamentChanged(tournamentId);
      return list(tournamentId);
    },

    async remove(tournamentId: string, logoId: string, actor: Principal, requestId?: string) {
      await context.db.transaction(async (transaction) => {
        const rows = await lockedRows(transaction, tournamentId);
        if (!rows.some((row) => row.id === logoId)) fail('NOT_FOUND', 'Logo tidak ditemukan');
        await transaction.delete(tournamentLogos).where(eq(tournamentLogos.id, logoId));
        await audit(transaction, tournamentId, actor, rows.map((row) => row.name), rows.filter((row) => row.id !== logoId).map((row) => row.name), requestId);
      });
      await context.realtime.tournamentChanged(tournamentId);
      return list(tournamentId);
    },

    /** For monitors: which logos, in order; each picture is then read once by its id. */
    async refs(principal: Principal, tournamentId: string): Promise<TournamentLogoRef[]> {
      await assertMember(principal, tournamentId);
      return context.db.select({ id: tournamentLogos.id }).from(tournamentLogos).where(eq(tournamentLogos.tournamentId, tournamentId)).orderBy(asc(tournamentLogos.position));
    },

    async read(principal: Principal, tournamentId: string, logoId: string): Promise<TournamentLogo> {
      await assertMember(principal, tournamentId);
      const [row] = await context.db
        .select({ id: tournamentLogos.id, name: tournamentLogos.name, dataUrl: tournamentLogos.dataUrl })
        .from(tournamentLogos)
        .where(and(eq(tournamentLogos.id, logoId), eq(tournamentLogos.tournamentId, tournamentId)));
      if (row === undefined) fail('NOT_FOUND', 'Logo tidak ditemukan');
      return row;
    },
  };
}

export type TournamentLogoService = ReturnType<typeof createTournamentLogoService>;
