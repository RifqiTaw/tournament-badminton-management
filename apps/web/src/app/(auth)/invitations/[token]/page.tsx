import { InvitationAcceptView } from '@/components/communities/invitation-accept-view';

export const metadata = { title: 'Accept invitation' };

export default async function InvitationAcceptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <main className="grid min-h-screen place-items-center bg-slate-950 p-4"><InvitationAcceptView token={token} /></main>;
}
