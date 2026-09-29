'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import { errorMessage } from '@/components/admin/feedback';
import { useAuth } from '@/components/auth/auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { adminApi } from '@/lib/api/admin';

export function TournamentPicker({ description, linkFor }: { description: string; linkFor: (tournamentId: string) => string }) {
  const { api, currentCommunityId } = useAuth();
  const resource = useAdminResource(() => currentCommunityId ? adminApi.tournaments.list(api, { communityId: currentCommunityId }).then((result) => result.data) : Promise.resolve([]), [api, currentCommunityId]);

  if (!currentCommunityId) return <EmptyState title="No community selected" description="Choose or create a community before managing tournaments." />;
  if (resource.loading) return <LoadingState label="Loading tournaments…" />;
  if (resource.error) return <ErrorState description={errorMessage(resource.error)} />;
  if (resource.data?.length === 0) return <EmptyState title="No tournaments yet" description="Create a tournament first, then open this workspace from its detail page." />;

  return <Card><CardHeader><CardTitle>Pick a tournament</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent><Table><TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader><TableBody>{resource.data?.map((tournament) => <TableRow key={tournament.id}><TableCell><p className="font-semibold">{tournament.name}</p><p className="text-xs text-slate-500">{tournament.slug}</p></TableCell><TableCell><Badge variant="outline">{tournament.status.replaceAll('_', ' ')}</Badge></TableCell><TableCell><Button asChild size="sm" variant="outline"><Link href={linkFor(tournament.id)}>Open<ArrowRight className="size-4" /></Link></Button></TableCell></TableRow>)}</TableBody></Table></CardContent></Card>;
}
