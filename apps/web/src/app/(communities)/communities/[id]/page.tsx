import { CommunityMembersView } from '@/components/communities/community-members-view';

export default async function CommunityMembersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CommunityMembersView communityId={id} />;
}
