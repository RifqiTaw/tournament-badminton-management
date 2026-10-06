import { AuthLayout } from '@/components/auth/auth-layout';
import { InvitationAcceptView } from '@/components/communities/invitation-accept-view';

export const metadata = { title: 'Terima undangan' };

export default async function InvitationAcceptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <AuthLayout><InvitationAcceptView token={token} /></AuthLayout>;
}
