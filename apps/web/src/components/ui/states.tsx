import { AlertCircle, Inbox, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

import { Card, CardContent } from './card';

function StateFrame({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <Card><CardContent className="flex min-h-44 flex-col items-center justify-center gap-3 text-center"><div className="text-slate-400">{icon}</div><div><p className="font-semibold">{title}</p><p className="mt-1 text-sm text-slate-500">{description}</p></div></CardContent></Card>;
}
export function LoadingState({ label = 'Loading…' }: { label?: string }) { return <StateFrame icon={<LoaderCircle className="size-7 animate-spin" />} title={label} description="Please wait while the latest data is loaded." />; }
export function EmptyState({ title = 'Nothing here yet', description = 'New items will appear here when they are available.' }: { title?: string; description?: string }) { return <StateFrame icon={<Inbox className="size-7" />} title={title} description={description} />; }
export function ErrorState({ title = 'Something went wrong', description = 'Try again or contact an administrator if the problem continues.' }: { title?: string; description?: string }) { return <StateFrame icon={<AlertCircle className="size-7 text-red-600" />} title={title} description={description} />; }
