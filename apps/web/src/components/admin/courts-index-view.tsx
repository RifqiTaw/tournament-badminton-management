'use client';

import { TournamentPicker } from '@/components/admin/tournament-picker';
import { PageHeading } from '@/components/page-heading';

export function CourtsIndexView() {
  return <><PageHeading eyebrow="Operasional turnamen" title="Lapangan" description="Kelola ketersediaan dan urutan lapangan per turnamen." /><TournamentPicker description="Pilih turnamen untuk mengelola lapangannya." linkFor={(id) => `/admin/tournaments/${id}/courts`} /></>;
}
