import type {
  AdminCategoryDetail,
  CategoryStatus,
  CommunityRole,
  CompetitionMode,
  CourtStatus,
  Discipline,
  InvitationStatus,
  MatchIncidentKind,
  MatchResultType,
  MatchStatus,
  PaymentStatus,
  QualificationStatus,
  RegistrationStatus,
  StageStatus,
  RefereeCallReason,
  TeamStatus,
  TournamentConfiguration,
  TournamentStatus,
} from '@tournament/contracts';

/** Why a court calls the tournament referee ("Panggil referee"). */
export const refereeCallReasonLabel: Record<RefereeCallReason, string> = {
  PROTEST: 'Protes / masalah',
  SHUTTLES: 'Kok habis',
  MEDICAL: 'Cedera / medis',
  OTHER: 'Lainnya',
};

/** What the court's referee notes during a match. */
export const incidentKindLabel: Record<MatchIncidentKind, string> = {
  WARNING: 'Kartu kuning',
  FAULT: 'Kartu merah',
  DISQUALIFICATION: 'Kartu hitam',
  INJURY: 'Cedera',
  SUSPENSION: 'Laga dihentikan',
  RESUME: 'Laga dilanjutkan',
};

/**
 * Indonesian display labels for the API's enum values. The values themselves stay
 * English (they are the API contract); only what the organiser reads is translated.
 */

export const tournamentStatusLabel: Record<TournamentStatus, string> = {
  DRAFT: 'Draf',
  REGISTRATION_OPEN: 'Pendaftaran dibuka',
  REGISTRATION_CLOSED: 'Pendaftaran ditutup',
  IN_PROGRESS: 'Berlangsung',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
};

export const categoryStatusLabel: Record<CategoryStatus, string> = {
  DRAFT: 'Draf',
  REGISTRATION: 'Pendaftaran',
  DRAW_COMPLETE: 'Undian selesai',
  GROUP_STAGE: 'Fase grup',
  KNOCKOUT_STAGE: 'Sistem gugur',
  COMPLETED: 'Selesai',
};

export const disciplineLabel: Record<Discipline, string> = {
  SINGLES: 'Tunggal',
  DOUBLES: 'Ganda',
  TRIPLES: 'Tiga lawan tiga',
};

export const competitionModeLabel: Record<CompetitionMode, string> = {
  INDIVIDUAL: 'Perorangan',
  TEAM: 'Beregu',
};

/**
 * What a category takes: a squad for beregu (its partai or relay segments set Tunggal or Ganda, so
 * the category has no kind of its own), otherwise a player (Tunggal) or a pair (Ganda).
 */
export function categoryKindLabel(category: { discipline: Discipline; competitionMode: CompetitionMode }): string {
  return category.competitionMode === 'TEAM' ? competitionModeLabel.TEAM : disciplineLabel[category.discipline];
}

export const stageStatusLabel: Record<StageStatus, string> = {
  PENDING: 'Belum dimulai',
  ACTIVE: 'Berjalan',
  COMPLETED: 'Selesai',
};

export const teamStatusLabel: Record<TeamStatus, string> = {
  ACTIVE: 'Aktif',
  WITHDRAWN: 'Mengundurkan diri',
  DISQUALIFIED: 'Didiskualifikasi',
};

export const matchStatusLabel: Record<MatchStatus, string> = {
  SCHEDULED: 'Terjadwal',
  READY: 'Siap main',
  IN_PROGRESS: 'LIVE',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
};

export const resultTypeLabel: Record<MatchResultType, string> = {
  NORMAL: 'Normal',
  WALKOVER: 'Walkover (WO)',
  RETIREMENT: 'Mundur (retired)',
  DISQUALIFICATION: 'Diskualifikasi',
  NO_RESULT: 'Tanpa hasil',
};

export const qualificationStatusLabel: Record<QualificationStatus, string> = {
  QUALIFIED: 'Lolos',
  ELIMINATED: 'Tersingkir',
  UNDECIDED: 'Belum pasti',
  TIE_UNRESOLVED: 'Seri belum diputuskan',
};

export const registrationStatusLabel: Record<RegistrationStatus, string> = {
  PENDING: 'Menunggu',
  CONFIRMED: 'Terkonfirmasi',
  WAITLISTED: 'Daftar tunggu',
  REJECTED: 'Ditolak',
  CANCELLED: 'Dibatalkan',
};

export const paymentStatusLabel: Record<PaymentStatus, string> = {
  UNPAID: 'Belum bayar',
  PAID: 'Lunas',
  WAIVED: 'Dibebaskan',
};

export const courtStatusLabel: Record<CourtStatus, string> = {
  AVAILABLE: 'Tersedia',
  IN_USE: 'Sedang dipakai',
  UNAVAILABLE: 'Ditutup (tidak tersedia)',
};

export const communityRoleLabel: Record<CommunityRole, string> = {
  OWNER: 'Pemilik',
  ADMIN: 'Admin',
  MEMBER: 'Anggota',
};

export const invitationStatusLabel: Record<InvitationStatus, string> = {
  PENDING: 'Menunggu',
  ACCEPTED: 'Diterima',
  REVOKED: 'Dicabut',
  EXPIRED: 'Kedaluwarsa',
};

/**
 * The three competition formats an organiser can pick. "Group stage only" is the
 * group format with the knockout stage switched off.
 */
export type CompetitionFormat = 'GROUP_KNOCKOUT' | 'GROUP_ONLY' | 'KNOCKOUT_ONLY';

export const competitionFormatLabel: Record<CompetitionFormat, string> = {
  GROUP_KNOCKOUT: 'Fase grup + sistem gugur',
  GROUP_ONLY: 'Fase grup saja',
  KNOCKOUT_ONLY: 'Sistem gugur saja',
};

export function competitionFormatOf(configuration: Pick<TournamentConfiguration, 'format' | 'knockout'>): CompetitionFormat {
  if (configuration.format === 'SINGLE_ELIMINATION') return 'KNOCKOUT_ONLY';
  return configuration.knockout.enabled ? 'GROUP_KNOCKOUT' : 'GROUP_ONLY';
}

/** "Fase grup + sistem gugur", or "Format belum dipilih" for an unconfigured category. */
export function categoryFormatText(category: Pick<AdminCategoryDetail, 'formatChosen' | 'configuration'>): string {
  return category.formatChosen ? competitionFormatLabel[competitionFormatOf(category.configuration)] : 'Format belum dipilih';
}

/** Falls back to the raw value (underscores spaced) for anything not mapped. */
export function label<T extends string>(map: Partial<Record<T, string>>, value: T): string {
  return map[value] ?? value.replaceAll('_', ' ');
}
