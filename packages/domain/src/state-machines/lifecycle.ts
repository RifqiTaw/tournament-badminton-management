import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { invalidStateTransition } from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { CategoryStatus, StageStatus, TournamentStatus } from '../types/enums.js';

/**
 * Tournament, category and stage lifecycles (tournament-lifecycle.md §2-§4).
 *
 * Each machine is a transition table plus guards. Guards that need facts the engine
 * cannot see — how many categories exist, whether every match is terminal — take
 * those facts as explicit context rather than reaching for them.
 */

// ---------------------------------------------------------------------------
// Tournament
// ---------------------------------------------------------------------------

export type TournamentCommand =
  | { readonly type: 'openRegistration' }
  | { readonly type: 'closeRegistration' }
  | { readonly type: 'start' }
  | { readonly type: 'complete' }
  | { readonly type: 'cancel'; readonly reason: string }
  | { readonly type: 'reopen'; readonly reason: string };

export interface TournamentContext {
  readonly categoryCount: number;
  readonly allCategoriesComplete: boolean;
  readonly allCategoriesMeetMinimumTeams: boolean;
}

export function transitionTournament(
  current: TournamentStatus,
  command: TournamentCommand,
  context: TournamentContext,
): Result<TournamentStatus, DomainError> {
  const isTerminal =
    current === TournamentStatus.COMPLETED || current === TournamentStatus.CANCELLED;

  switch (command.type) {
    case 'openRegistration':
      if (current !== TournamentStatus.DRAFT) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.REGISTRATION_OPEN,
            'pendaftaran hanya bisa dibuka dari status draf',
          ),
        );
      }
      if (context.categoryCount === 0) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.REGISTRATION_OPEN,
            'buat minimal satu kategori dulu',
          ),
        );
      }
      return ok(TournamentStatus.REGISTRATION_OPEN);

    case 'closeRegistration':
      if (current !== TournamentStatus.REGISTRATION_OPEN) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.REGISTRATION_CLOSED,
            'pendaftaran belum dibuka',
          ),
        );
      }
      return ok(TournamentStatus.REGISTRATION_CLOSED);

    case 'start':
      if (current !== TournamentStatus.REGISTRATION_CLOSED) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.IN_PROGRESS,
            'tutup pendaftaran dulu',
          ),
        );
      }
      if (!context.allCategoriesMeetMinimumTeams) {
        return err(
          domainError(
            DomainErrorCode.INSUFFICIENT_TEAMS,
            'Setiap kategori harus memenuhi jumlah tim minimal sebelum turnamen dimulai',
          ),
        );
      }
      return ok(TournamentStatus.IN_PROGRESS);

    case 'complete':
      if (current !== TournamentStatus.IN_PROGRESS) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.COMPLETED,
            'turnamen belum berlangsung',
          ),
        );
      }
      if (!context.allCategoriesComplete) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.COMPLETED,
            'semua kategori harus selesai dulu',
          ),
        );
      }
      return ok(TournamentStatus.COMPLETED);

    case 'cancel':
      if (isTerminal) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.CANCELLED,
            'turnamen sudah selesai atau dibatalkan',
          ),
        );
      }
      if (command.reason.trim().length === 0) {
        return err(
          domainError(DomainErrorCode.INVALID_STATE_TRANSITION, 'Pembatalan wajib disertai alasan'),
        );
      }
      return ok(TournamentStatus.CANCELLED);

    // The one route back out of COMPLETED, and deliberately explicit: a tournament
    // is functionally immutable once complete (tournament-rules.md §10).
    case 'reopen':
      if (current !== TournamentStatus.COMPLETED) {
        return err(
          invalidStateTransition(
            'tournament',
            current,
            TournamentStatus.IN_PROGRESS,
            'hanya turnamen yang sudah selesai yang bisa dibuka kembali',
          ),
        );
      }
      if (command.reason.trim().length === 0) {
        return err(
          domainError(DomainErrorCode.INVALID_STATE_TRANSITION, 'Membuka kembali wajib disertai alasan'),
        );
      }
      return ok(TournamentStatus.IN_PROGRESS);

    default:
      return err(
        domainError(DomainErrorCode.INVALID_STATE_TRANSITION, 'Aksi turnamen tidak dikenal'),
      );
  }
}

// ---------------------------------------------------------------------------
// Category
// ---------------------------------------------------------------------------

export type CategoryCommand =
  | { readonly type: 'openRegistration' }
  | { readonly type: 'completeDraw' }
  | { readonly type: 'startGroupStage' }
  | { readonly type: 'startKnockoutStage' }
  | { readonly type: 'complete' };

export interface CategoryContext {
  readonly hasGroupStage: boolean;
  readonly configurationValid: boolean;
  readonly confirmedTeams: number;
  readonly minTeams: number;
  readonly allGroupMatchesTerminal: boolean;
  /** False when any unresolved tie straddles a qualification cut-off. */
  readonly qualificationResolved: boolean;
  readonly championResolved: boolean;
}

export function transitionCategory(
  current: CategoryStatus,
  command: CategoryCommand,
  context: CategoryContext,
): Result<CategoryStatus, DomainError> {
  switch (command.type) {
    case 'openRegistration':
      if (current !== CategoryStatus.DRAFT) {
        return err(
          invalidStateTransition('category', current, CategoryStatus.REGISTRATION, 'kategori bukan draf'),
        );
      }
      if (!context.configurationValid) {
        return err(
          domainError(
            DomainErrorCode.INVALID_CONFIGURATION,
            'Pengaturan kategori harus valid sebelum pendaftaran dibuka',
          ),
        );
      }
      return ok(CategoryStatus.REGISTRATION);

    case 'completeDraw':
      if (current !== CategoryStatus.REGISTRATION) {
        return err(
          invalidStateTransition(
            'category',
            current,
            CategoryStatus.DRAW_COMPLETE,
            'kategori tidak sedang menerima pendaftaran',
          ),
        );
      }
      if (context.confirmedTeams < context.minTeams) {
        return err(
          domainError(
            DomainErrorCode.INSUFFICIENT_TEAMS,
            `Kategori ini butuh minimal ${context.minTeams} tim, sekarang ${context.confirmedTeams}`,
            { confirmedTeams: context.confirmedTeams, minTeams: context.minTeams },
          ),
        );
      }
      return ok(CategoryStatus.DRAW_COMPLETE);

    case 'startGroupStage':
      if (current !== CategoryStatus.DRAW_COMPLETE) {
        return err(
          invalidStateTransition(
            'category',
            current,
            CategoryStatus.GROUP_STAGE,
            'undian harus selesai dulu',
          ),
        );
      }
      if (!context.hasGroupStage) {
        return err(
          invalidStateTransition(
            'category',
            current,
            CategoryStatus.GROUP_STAGE,
            'kategori ini tidak punya fase grup',
          ),
        );
      }
      return ok(CategoryStatus.GROUP_STAGE);

    /**
     * The single most important gate in the system: standings, tie resolution and
     * qualification must all agree before anything irreversible happens.
     */
    case 'startKnockoutStage': {
      const fromGroups = current === CategoryStatus.GROUP_STAGE;
      const directEntry = current === CategoryStatus.DRAW_COMPLETE && !context.hasGroupStage;

      if (!fromGroups && !directEntry) {
        return err(
          invalidStateTransition(
            'category',
            current,
            CategoryStatus.KNOCKOUT_STAGE,
            'kategori belum siap untuk babak gugur',
          ),
        );
      }
      if (fromGroups && !context.allGroupMatchesTerminal) {
        return err(
          domainError(
            DomainErrorCode.STAGE_NOT_COMPLETE,
            'Semua pertandingan grup harus selesai sebelum babak gugur dimulai',
          ),
        );
      }
      if (fromGroups && !context.qualificationResolved) {
        return err(
          domainError(
            DomainErrorCode.UNRESOLVED_TIE_BLOCKS_QUALIFICATION,
            'Ada hasil seri yang belum diputuskan sehingga kualifikasi tertahan',
          ),
        );
      }
      return ok(CategoryStatus.KNOCKOUT_STAGE);
    }

    case 'complete':
      if (current !== CategoryStatus.KNOCKOUT_STAGE) {
        return err(
          invalidStateTransition(
            'category',
            current,
            CategoryStatus.COMPLETED,
            'babak gugur harus sedang berjalan',
          ),
        );
      }
      if (!context.championResolved) {
        return err(
          invalidStateTransition(
            'category',
            current,
            CategoryStatus.COMPLETED,
            'juara belum ditentukan',
          ),
        );
      }
      return ok(CategoryStatus.COMPLETED);

    default:
      return err(
        domainError(DomainErrorCode.INVALID_STATE_TRANSITION, 'Aksi kategori tidak dikenal'),
      );
  }
}

// ---------------------------------------------------------------------------
// Stage
// ---------------------------------------------------------------------------

export type StageCommand =
  | { readonly type: 'activate' }
  | { readonly type: 'complete' }
  | { readonly type: 'reset'; readonly reason: string; readonly force: boolean };

export interface StageContext {
  /** True when no previous stage exists, or the previous one is COMPLETED. */
  readonly previousStageComplete: boolean;
  readonly configurationValid: boolean;
  readonly allMatchesTerminal: boolean;
  readonly hasCompletedMatches: boolean;
}

export function transitionStage(
  current: StageStatus,
  command: StageCommand,
  context: StageContext,
): Result<StageStatus, DomainError> {
  switch (command.type) {
    case 'activate':
      if (current !== StageStatus.PENDING) {
        return err(
          invalidStateTransition('stage', current, StageStatus.ACTIVE, 'babak ini sudah dimulai'),
        );
      }
      // V1 has no overlapping stages: stage n+1 waits for stage n.
      if (!context.previousStageComplete) {
        return err(
          invalidStateTransition(
            'stage',
            current,
            StageStatus.ACTIVE,
            'babak sebelumnya belum selesai',
          ),
        );
      }
      if (!context.configurationValid) {
        return err(
          domainError(
            DomainErrorCode.INVALID_CONFIGURATION,
            'Pengaturan harus valid untuk jumlah tim saat ini sebelum babak diaktifkan',
          ),
        );
      }
      return ok(StageStatus.ACTIVE);

    case 'complete':
      if (current !== StageStatus.ACTIVE) {
        return err(
          invalidStateTransition('stage', current, StageStatus.COMPLETED, 'babak ini tidak sedang berjalan'),
        );
      }
      if (!context.allMatchesTerminal) {
        return err(
          domainError(
            DomainErrorCode.STAGE_NOT_COMPLETE,
            'Semua pertandingan di babak ini harus selesai dulu',
          ),
        );
      }
      return ok(StageStatus.COMPLETED);

    /**
     * Resetting is not a normal transition: it destroys generated structure and
     * matches. It is refused outright once results exist, unless an admin explicitly
     * forces it with a reason (tournament-lifecycle.md §4).
     */
    case 'reset':
      if (current === StageStatus.PENDING) {
        return err(
          invalidStateTransition('stage', current, StageStatus.PENDING, 'babak ini belum dimulai'),
        );
      }
      if (command.reason.trim().length === 0) {
        return err(
          domainError(DomainErrorCode.INVALID_STATE_TRANSITION, 'Mengulang babak wajib disertai alasan'),
        );
      }
      if (context.hasCompletedMatches && !command.force) {
        return err(
          domainError(
            DomainErrorCode.INVALID_STATE_TRANSITION,
            'Babak ini sudah punya pertandingan yang selesai; mengulang babak harus dipaksa secara eksplisit',
            { hasCompletedMatches: true },
          ),
        );
      }
      return ok(StageStatus.PENDING);

    default:
      return err(domainError(DomainErrorCode.INVALID_STATE_TRANSITION, 'Aksi babak tidak dikenal'));
  }
}
