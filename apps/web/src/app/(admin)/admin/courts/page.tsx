import { TournamentPicker } from '@/components/admin/tournament-picker';
import { PageHeading } from '@/components/page-heading';

export default function AdminCourtsPage() {
  return <><PageHeading eyebrow="Tournament operations" title="Courts" description="Manage court availability and display order per tournament." /><TournamentPicker description="Choose a tournament to manage its courts." linkFor={(id) => `/admin/tournaments/${id}/courts`} /></>;
}
