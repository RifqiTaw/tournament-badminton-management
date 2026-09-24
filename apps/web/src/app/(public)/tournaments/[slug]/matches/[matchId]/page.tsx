import { notFound } from 'next/navigation';

import { MatchDetailView } from '@/components/public/public-views';
import { RealtimeRefreshBoundary } from '@/components/realtime/realtime-refresh-boundary';
import { ApiClientError } from '@/lib/api/client';
import { publicApi } from '@/lib/api/public';
import { createServerApiClient } from '@/lib/api/server';

export const dynamic = 'force-dynamic';

export default async function MatchPage({ params }: { params: Promise<{ slug: string; matchId: string }> }) {
  const { slug, matchId } = await params;
  const api = createServerApiClient();
  try {
    const [tournament, match] = await Promise.all([publicApi.tournament(api, slug), publicApi.match(api, matchId)]);
    const [category, teams] = await Promise.all([publicApi.category(api, match.categoryId), publicApi.teams(api, match.categoryId)]);
    if (category.tournamentId !== tournament.id) notFound();
    return <RealtimeRefreshBoundary subscription={{ scope: 'MATCH', id: matchId }} revision={match.revision}><MatchDetailView match={match} category={category} tournament={tournament} teams={teams.data} /></RealtimeRefreshBoundary>;
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) notFound();
    throw error;
  }
}
