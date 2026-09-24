import type {
  BracketView,
  CategoryDetail,
  CategoryStandings,
  Court,
  Group,
  MatchDetail,
  MatchSummary,
  Stage,
  Team,
  TournamentDetail,
  TournamentSummary,
} from '@tournament/contracts';
import { CalendarDays, MapPin, Trophy, Users } from 'lucide-react';
import Link from 'next/link';

import { PageHeading } from '@/components/page-heading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/states';

export function TournamentList({ tournaments }: { tournaments: TournamentSummary[] }) {
  if (tournaments.length === 0) return <EmptyState title="No published tournaments" description="Published tournaments will appear here when organizers make them available." />;
  return <div className="grid gap-4 md:grid-cols-2">{tournaments.map((tournament) => <Card key={tournament.id}>
    <CardHeader><div className="flex items-start justify-between gap-3"><div><CardTitle>{tournament.name}</CardTitle><CardDescription>{tournament.organizerName ?? 'Tournament organizer'}</CardDescription></div><StatusBadge status={tournament.status} /></div></CardHeader>
    <CardContent className="space-y-4"><div className="space-y-2 text-sm text-slate-600"><p className="flex items-center gap-2"><CalendarDays className="size-4" />{dateRange(tournament.startDate, tournament.endDate)}</p><p className="flex items-center gap-2"><MapPin className="size-4" />{tournament.venue ?? 'Venue to be announced'}</p></div><Button asChild className="w-full"><Link href={`/tournaments/${tournament.slug}`}>View tournament</Link></Button></CardContent>
  </Card>)}</div>;
}

export function TournamentHero({ tournament }: { tournament: TournamentDetail }) {
  return <PageHeading eyebrow="Tournament" title={tournament.name} description={tournament.description ?? `${dateRange(tournament.startDate, tournament.endDate)}${tournament.venue ? ` at ${tournament.venue}` : ''}.`} action={<StatusBadge status={tournament.status} />} />;
}

export function TournamentNavigation({ slug, active }: { slug: string; active: string }) {
  const links = [{ key: 'overview', label: 'Overview', href: `/tournaments/${slug}` }, { key: 'categories', label: 'Categories', href: `/tournaments/${slug}/categories` }, { key: 'matches', label: 'Matches', href: `/tournaments/${slug}/matches` }, { key: 'results', label: 'Results', href: `/tournaments/${slug}/results` }];
  return <nav aria-label="Tournament sections" className="mb-6 flex gap-2 overflow-x-auto border-b border-stone-200 pb-3">{links.map((item) => <Link key={item.key} href={item.href} className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium ${active === item.key ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-white'}`}>{item.label}</Link>)}</nav>;
}

export function TournamentOverview({ tournament, categories }: { tournament: TournamentDetail; categories: CategoryDetail[] }) {
  return <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]"><Card><CardHeader><CardTitle>Tournament information</CardTitle></CardHeader><CardContent className="grid gap-4 sm:grid-cols-2"><Info label="Dates" value={dateRange(tournament.startDate, tournament.endDate)} /><Info label="Venue" value={tournament.venue ?? 'To be announced'} /><Info label="Organizer" value={tournament.organizerName ?? 'Not listed'} /><Info label="Timezone" value={tournament.timezone} /></CardContent></Card><Card><CardHeader><CardTitle>Competition</CardTitle><CardDescription>Published categories and courts.</CardDescription></CardHeader><CardContent className="grid grid-cols-2 gap-3"><Info label="Categories" value={String(categories.length)} /><Info label="Courts" value={String(tournament.courts.length)} /></CardContent></Card></div>;
}

export function CategoryCards({ slug, categories }: { slug: string; categories: CategoryDetail[] }) {
  if (categories.length === 0) return <EmptyState title="No published categories" description="Competition categories have not been published yet." />;
  return <div className="grid gap-4 md:grid-cols-2">{categories.map((category) => <Card key={category.id}><CardHeader><div className="flex justify-between gap-3"><div><CardTitle>{category.name}</CardTitle><CardDescription>{category.discipline.replaceAll('_', ' ')} · {category.format.replaceAll('_', ' ')}</CardDescription></div><StatusBadge status={category.status} /></div></CardHeader><CardContent className="space-y-4"><p className="text-sm text-slate-600">{category.formatSummary.scoring}</p><p className="flex items-center gap-2 text-sm text-slate-600"><Users className="size-4" />{category.confirmedTeams} confirmed teams</p><Button asChild variant="outline" className="w-full"><Link href={`/tournaments/${slug}/category/${category.id}`}>Open category</Link></Button></CardContent></Card>)}</div>;
}

export function CategoryHeader({ tournament, category, active }: { tournament: TournamentDetail; category: CategoryDetail; active: string }) {
  const root = `/tournaments/${tournament.slug}/category/${category.id}`;
  const sections = ['overview', 'groups', 'standings', 'matches', 'bracket'];
  return <><div className="mb-5"><Link href={`/tournaments/${tournament.slug}/categories`} className="text-sm font-semibold text-emerald-800 hover:underline">← {tournament.name}</Link><div className="mt-3 flex flex-wrap items-start justify-between gap-3"><div><p className="text-sm font-semibold uppercase tracking-wide text-emerald-700">{category.code}</p><h1 className="text-3xl font-black tracking-tight">{category.name}</h1><p className="mt-1 text-slate-600">{category.discipline.replaceAll('_', ' ')} · {category.format.replaceAll('_', ' ')}</p></div><StatusBadge status={category.status} /></div></div><nav aria-label="Category sections" className="mb-6 flex gap-2 overflow-x-auto border-b border-stone-200 pb-3">{sections.map((section) => <Link key={section} href={section === 'overview' ? root : `${root}/${section}`} className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium capitalize ${active === section ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-white'}`}>{section}</Link>)}</nav></>;
}

export function CategoryOverview({ category, teams, stages }: { category: CategoryDetail; teams: Team[]; stages: Stage[] }) {
  return <div className="space-y-4"><div className="grid gap-4 md:grid-cols-3"><InfoCard title="Scoring" value={category.formatSummary.scoring} /><InfoCard title="Group stage" value={category.formatSummary.groupStage ?? 'Not used'} /><InfoCard title="Knockout" value={category.formatSummary.knockout ?? 'Not used'} /></div><Card><CardHeader><CardTitle>Competition stages</CardTitle></CardHeader><CardContent className="grid gap-3 sm:grid-cols-2">{stages.length === 0 ? <p className="text-sm text-slate-500">Stages have not been published yet.</p> : stages.map((stage) => <div key={stage.id} className="rounded-xl bg-slate-50 p-4"><div className="flex justify-between gap-2"><strong>{stage.sequence}. {stage.name}</strong><StatusBadge status={stage.status} /></div><p className="mt-1 text-sm text-slate-500">{stage.type.replaceAll('_', ' ')}</p></div>)}</CardContent></Card><TeamCards teams={teams} /></div>;
}

export function TeamCards({ teams }: { teams: Team[] }) {
  return <Card><CardHeader><CardTitle>Teams and participants</CardTitle><CardDescription>{teams.length} published competing teams.</CardDescription></CardHeader><CardContent>{teams.length === 0 ? <p className="text-sm text-slate-500">No teams have been published.</p> : <div className="grid gap-3 sm:grid-cols-2">{teams.map((team) => <div key={team.id} className="rounded-xl border border-slate-200 p-4"><div className="flex items-start justify-between gap-2"><strong>{team.displayName}</strong>{team.seed ? <Badge variant="secondary">Seed {team.seed}</Badge> : null}</div><p className="mt-1 text-sm text-slate-500">{team.members.map((member) => member.player.displayName ?? member.player.fullName).join(' / ')}{team.clubName ? ` · ${team.clubName}` : ''}</p></div>)}</div>}</CardContent></Card>;
}

export function GroupsView({ groups, teams, matches, slug }: { groups: Group[]; teams: Team[]; matches: MatchSummary[]; slug: string }) {
  const names = teamNames(teams);
  if (groups.length === 0) return <EmptyState title="No groups available" description="The group draw has not been published for this category." />;
  return <div className="space-y-5">{groups.map((group) => <Card key={group.id}><CardHeader><div className="flex justify-between gap-2"><CardTitle>{group.name}</CardTitle><StatusBadge status={group.status} /></div></CardHeader><CardContent className="space-y-5"><div className="grid gap-2 sm:grid-cols-2">{group.memberships.map((membership) => <div key={membership.teamId} className="flex items-center gap-3 rounded-lg bg-slate-50 p-3"><span className="grid size-7 place-items-center rounded-full bg-white text-sm font-bold">{membership.position}</span><span className="font-medium">{names.get(membership.teamId) ?? 'Team unavailable'}</span></div>)}</div><PublicMatches matches={matches.filter((match) => match.groupId === group.id)} teams={teams} courts={[]} slug={slug} compact /></CardContent></Card>)}</div>;
}

export function StandingsView({ standings, teams }: { standings: CategoryStandings; teams: Team[] }) {
  const names = teamNames(teams);
  if (standings.tables.length === 0) return <EmptyState title="No standings available" description="Standings will appear after group play is published." />;
  return <div className="space-y-5">{standings.tables.map((table) => <Card key={table.groupId}><CardHeader><div className="flex justify-between gap-2"><CardTitle>{table.groupName}</CardTitle><Badge variant="secondary">{table.isComplete ? 'Complete' : 'In progress'}</Badge></div></CardHeader><CardContent className="space-y-4"><div className="overflow-x-auto"><table className="w-full min-w-[680px] text-sm"><thead><tr className="border-b text-left text-slate-500"><th className="p-2">#</th><th className="p-2">Team</th><th className="p-2 text-center">P</th><th className="p-2 text-center">W</th><th className="p-2 text-center">L</th><th className="p-2 text-center">Sets</th><th className="p-2 text-center">Points</th><th className="p-2">Status</th></tr></thead><tbody>{table.rows.map((row) => <tr key={row.teamId} className="border-b last:border-0"><td className="p-2 font-bold">{row.rank}</td><td className="p-2 font-medium">{names.get(row.teamId) ?? 'Team unavailable'}</td><td className="p-2 text-center">{row.played}</td><td className="p-2 text-center">{row.wins}</td><td className="p-2 text-center">{row.losses}</td><td className="p-2 text-center">{row.setsWon}–{row.setsLost}</td><td className="p-2 text-center">{row.matchPoints}</td><td className="p-2"><Badge variant={row.qualificationStatus === 'QUALIFIED' ? 'default' : row.qualificationStatus === 'TIE_UNRESOLVED' ? 'destructive' : 'secondary'}>{row.qualificationStatus.replaceAll('_', ' ')}</Badge></td></tr>)}</tbody></table></div>{table.unresolvedTies.map((tie) => <div key={tie.tieGroupId} role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"><strong>Unresolved tie at rank {tie.rank}.</strong> {tie.teamIds.map((id) => names.get(id) ?? id).join(', ')}{tie.blocksQualification ? ' — qualification is blocked.' : ''}</div>)}</CardContent></Card>)}</div>;
}

export function PublicMatches({ matches, teams, courts, slug, compact = false, mode = 'all' }: { matches: MatchSummary[]; teams: Team[]; courts: Court[]; slug: string; compact?: boolean; mode?: 'all' | 'upcoming' | 'completed' }) {
  const names = teamNames(teams);
  const courtNames = new Map(courts.map((court) => [court.id, court.name]));
  const visible = matches.filter((match) => mode === 'all' || (mode === 'completed' ? match.status === 'COMPLETED' : match.status !== 'COMPLETED' && match.status !== 'CANCELLED'));
  if (visible.length === 0) return <EmptyState title={mode === 'completed' ? 'No results yet' : 'No matches available'} description={mode === 'completed' ? 'Completed results will appear here.' : 'Fixtures have not been published for this view.'} />;
  return <div className={compact ? 'space-y-2' : 'grid gap-4 md:grid-cols-2'}>{visible.map((match) => <div key={match.id} className="rounded-xl border border-slate-200 bg-white p-4"><div className="flex items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{match.roundLabel}</p><p className="mt-1 text-sm text-slate-500">{match.scheduledAt ? new Date(match.scheduledAt).toLocaleString() : 'Time not scheduled'} · {match.courtId ? courtNames.get(match.courtId) ?? 'Court assigned' : 'Court TBD'}</p></div><StatusBadge status={match.status} /></div><div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center"><div><strong>{match.homeTeamId ? names.get(match.homeTeamId) ?? 'TBD' : 'TBD'}</strong>{match.status === 'COMPLETED' && match.resultType !== 'WALKOVER' ? <p className="text-xl font-black">{match.homeSetsWon}</p> : null}</div><span className="text-slate-400">vs</span><div><strong>{match.awayTeamId ? names.get(match.awayTeamId) ?? 'TBD' : 'TBD'}</strong>{match.status === 'COMPLETED' && match.resultType !== 'WALKOVER' ? <p className="text-xl font-black">{match.awaySetsWon}</p> : null}</div></div>{match.status === 'COMPLETED' ? <p className="mt-3 text-center text-sm text-slate-600">{resultLabel(match, names)}</p> : null}<Button asChild variant="outline" size="sm" className="mt-4 w-full"><Link href={`/tournaments/${slug}/matches/${match.id}`}>Match details</Link></Button></div>)}</div>;
}

export function BracketView({ view, teams, slug }: { view: BracketView | null; teams: Team[]; slug: string }) {
  if (view === null) return <EmptyState title="Bracket not available" description="The knockout bracket has not been published yet." />;
  const names = teamNames(teams);
  const slotsById = new Map(view.bracket.slots.map((slot) => [slot.id, slot]));
  const sections = ['MAIN', ...(view.bracket.thirdPlaceMatch ? ['THIRD_PLACE'] : [])] as const;
  return <div className="space-y-6">{view.championTeamId ? <Card className="border-amber-300 bg-amber-50"><CardContent className="flex items-center gap-3 p-5"><Trophy className="size-8 text-amber-600" /><div><p className="text-sm font-semibold uppercase text-amber-800">Champion</p><p className="text-xl font-black">{names.get(view.championTeamId) ?? 'Team unavailable'}</p></div></CardContent></Card> : null}{sections.map((section) => { const rounds = view.bracket.rounds.filter((round) => round.section === section); if (rounds.length === 0) return null; return <section key={section}><h2 className="mb-3 text-xl font-bold">{section === 'MAIN' ? 'Main bracket' : 'Third-place bracket'}</h2><div className="flex gap-4 overflow-x-auto pb-4">{rounds.map((round) => <div key={`${section}-${round.roundNumber}`} className="w-72 shrink-0"><h3 className="mb-2 font-semibold">{round.name}</h3><div className="space-y-3">{view.bracket.slots.filter((slot) => slot.section === section && slot.roundNumber === round.roundNumber).map((slot) => { const match = view.matches.find((candidate) => candidate.bracketSlotId === slot.id); const target = slot.feedsIntoSlotId ? slotsById.get(slot.feedsIntoSlotId) : undefined; return <Card key={slot.id}><CardContent className="p-4"><p className="text-xs font-semibold text-slate-500">Round {slot.roundNumber} · Slot {slot.slotIndex}</p><p className="mt-2 font-semibold">{slot.isBye ? 'Bye' : slot.teamId ? names.get(slot.teamId) ?? 'Team unavailable' : 'Awaiting participant'}</p>{slot.seedNumber ? <p className="text-xs text-slate-500">Seed {slot.seedNumber}</p> : null}{match ? <div className="mt-3 border-t pt-3 text-sm"><p>{match.homeTeamId ? names.get(match.homeTeamId) ?? 'TBD' : 'TBD'} {match.status === 'COMPLETED' ? match.homeSetsWon : ''}</p><p>{match.awayTeamId ? names.get(match.awayTeamId) ?? 'TBD' : 'TBD'} {match.status === 'COMPLETED' ? match.awaySetsWon : ''}</p><Link href={`/tournaments/${slug}/matches/${match.id}`} className="mt-2 inline-block font-semibold text-emerald-800 hover:underline">View match</Link></div> : null}{target ? <p className="mt-3 text-xs text-slate-500">Advances to Round {target.roundNumber} · Slot {target.slotIndex}</p> : !round.hasMatches ? <p className="mt-3 text-xs text-slate-500">Final placement</p> : null}</CardContent></Card>; })}</div></div>)}</div></section>; })}</div>;
}

export function MatchDetailView({ match, category, tournament, teams }: { match: MatchDetail; category: CategoryDetail; tournament: TournamentDetail; teams: Team[] }) {
  const names = teamNames(teams);
  const home = match.homeTeamId ? names.get(match.homeTeamId) ?? 'TBD' : 'TBD';
  const away = match.awayTeamId ? names.get(match.awayTeamId) ?? 'TBD' : 'TBD';
  const court = tournament.courts.find((item) => item.id === match.courtId)?.name ?? 'Court TBD';
  return <div className="space-y-5"><div><Link href={`/tournaments/${tournament.slug}/category/${category.id}/matches`} className="text-sm font-semibold text-emerald-800 hover:underline">← {category.name} matches</Link><div className="mt-3 flex justify-between gap-3"><div><p className="text-sm text-slate-500">{tournament.name} · {category.name}</p><h1 className="text-3xl font-black">{match.roundLabel}</h1><p className="mt-1 text-slate-600">{match.scheduledAt ? new Date(match.scheduledAt).toLocaleString() : 'Time not scheduled'} · {court}</p></div><StatusBadge status={match.status} /></div></div><Card><CardContent className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 p-6 text-center"><div><p className="font-bold">{home}</p><p className="mt-2 text-4xl font-black">{match.resultType === 'WALKOVER' ? '—' : match.homeSetsWon}</p></div><span className="text-slate-400">vs</span><div><p className="font-bold">{away}</p><p className="mt-2 text-4xl font-black">{match.resultType === 'WALKOVER' ? '—' : match.awaySetsWon}</p></div></CardContent></Card>{match.status === 'COMPLETED' ? <Card><CardHeader><CardTitle>Result</CardTitle><CardDescription>{resultLabel(match, names)}</CardDescription></CardHeader><CardContent>{match.sets.length === 0 ? <p className="text-sm text-slate-500">No rally scores were recorded for this result.</p> : <div className="space-y-2">{match.sets.map((set) => <div key={set.setNumber} className="grid grid-cols-[1fr_auto_auto_auto] gap-3 rounded-lg bg-slate-50 p-3"><span>Set {set.setNumber}</span><strong>{set.homeScore}</strong><span>–</span><strong>{set.awayScore}</strong></div>)}</div>}</CardContent></Card> : <EmptyState title="Match not completed" description="The published result and set scores will appear here after completion." />}</div>;
}

function resultLabel(match: MatchSummary | MatchDetail, names: Map<string, string>) {
  const walkoverAgainst = 'walkoverAgainstTeamId' in match ? match.walkoverAgainstTeamId : null;
  const retired = 'retiredTeamId' in match ? match.retiredTeamId : null;
  if (match.resultType === 'WALKOVER') return `Walkover. Winner: ${match.winnerTeamId ? names.get(match.winnerTeamId) ?? 'Team unavailable' : 'Not decided'}${walkoverAgainst ? `; ${names.get(walkoverAgainst) ?? 'team'} conceded` : ''}.`;
  if (match.resultType === 'RETIREMENT') return `Retirement. Winner: ${match.winnerTeamId ? names.get(match.winnerTeamId) ?? 'Team unavailable' : 'Not decided'}${retired ? `; ${names.get(retired) ?? 'team'} retired` : ''}.`;
  return match.winnerTeamId ? `Winner: ${names.get(match.winnerTeamId) ?? 'Team unavailable'}.` : 'Result recorded.';
}

function StatusBadge({ status }: { status: string }) { return <Badge variant={status === 'CANCELLED' ? 'destructive' : status === 'COMPLETED' || status === 'IN_PROGRESS' ? 'default' : 'secondary'}>{status.replaceAll('_', ' ')}</Badge>; }
function Info({ label, value }: { label: string; value: string }) { return <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-1 font-medium">{value}</p></div>; }
function InfoCard({ title, value }: { title: string; value: string }) { return <Card><CardHeader><CardTitle className="text-base">{title}</CardTitle><CardDescription>{value}</CardDescription></CardHeader></Card>; }
function teamNames(teams: Team[]) { return new Map(teams.map((team) => [team.id, team.displayName])); }
function dateRange(start: string | null, end: string | null) { if (start === null) return 'Dates to be announced'; if (end === null || start === end) return start; return `${start} – ${end}`; }
