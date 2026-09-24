import { ListChecks, MapPin, Settings2, Trophy, UserRound, UsersRound } from 'lucide-react';
import Link from 'next/link';

import { PageHeading } from '@/components/page-heading';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

const workflows = [
  { href: '/admin/tournaments', label: 'Tournaments', description: 'Lifecycle, categories, configuration, draw, and competition progression.', icon: Trophy },
  { href: '/admin/players', label: 'Players', description: 'Protected player records and roster details.', icon: UserRound },
  { href: '/admin/registrations', label: 'Registrations', description: 'Category entry, status decisions, and team materialisation.', icon: Settings2 },
  { href: '/admin/teams', label: 'Teams and pairs', description: 'Members, seeds, metadata, withdrawal, and disqualification.', icon: UsersRound },
  { href: '/admin/matches', label: 'Matches', description: 'Fixtures, status, schedule, courts, and scorer assignment.', icon: ListChecks },
  { href: '/admin/tournaments', label: 'Courts', description: 'Open a tournament to manage its courts and availability.', icon: MapPin },
] as const;

export default function AdminDashboardPage() {
  return <><PageHeading eyebrow="Administrator" title="Operations dashboard" description="Choose a workflow. All tournament decisions and derived competition state remain authoritative on the API." /><div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{workflows.map(({ href, label, description, icon: Icon }) => <Link href={href} key={`${label}-${href}`}><Card className="h-full transition hover:border-emerald-300 hover:shadow-md"><CardHeader><div className="mb-2 grid size-10 place-items-center rounded-xl bg-emerald-100 text-emerald-800"><Icon className="size-5" /></div><CardTitle>{label}</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent className="text-sm font-semibold text-emerald-800">Open workflow →</CardContent></Card></Link>)}</div></>;
}
