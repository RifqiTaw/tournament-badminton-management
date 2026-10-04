import { ListChecks, MapPin, Settings2, Trophy, UserRound, UsersRound } from 'lucide-react';
import Link from 'next/link';

import { PageHeading } from '@/components/page-heading';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

const workflows = [
  { href: '/admin/tournaments', label: 'Turnamen', description: 'Tahapan turnamen, kategori, format, undian, dan jalannya kompetisi.', icon: Trophy },
  { href: '/admin/players', label: 'Pemain', description: 'Data pemain dan detail daftar pemain.', icon: UserRound },
  { href: '/admin/registrations', label: 'Pendaftaran', description: 'Pendaftaran per kategori, keputusan status, dan pembentukan tim.', icon: Settings2 },
  { href: '/admin/teams', label: 'Tim dan pasangan', description: 'Anggota, unggulan, data tim, pengunduran diri, dan diskualifikasi.', icon: UsersRound },
  { href: '/admin/matches', label: 'Pertandingan', description: 'Jadwal, status, lapangan, dan pencatat skor.', icon: ListChecks },
  { href: '/admin/tournaments', label: 'Lapangan', description: 'Buka turnamen untuk mengelola lapangan dan ketersediaannya.', icon: MapPin },
] as const;

export default function AdminDashboardPage() {
  return <><PageHeading eyebrow="Administrator" title="Dasbor operasional" description="Pilih menu yang ingin dikerjakan." /><div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{workflows.map(({ href, label, description, icon: Icon }) => <Link href={href} key={`${label}-${href}`}><Card className="h-full transition hover:border-emerald-300 hover:shadow-md"><CardHeader><div className="mb-2 grid size-10 place-items-center rounded-xl bg-emerald-100 text-emerald-800"><Icon className="size-5" /></div><CardTitle>{label}</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent className="text-sm font-semibold text-emerald-800">Buka →</CardContent></Card></Link>)}</div></>;
}
