import { AlertCircle, Inbox, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

import { Card, CardContent } from './card';

function StateFrame({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <Card><CardContent className="flex min-h-44 flex-col items-center justify-center gap-3 text-center"><div className="text-slate-400">{icon}</div><div><p className="font-semibold">{title}</p><p className="mt-1 text-sm text-slate-500">{description}</p></div></CardContent></Card>;
}
export function LoadingState({ label = 'Memuat…' }: { label?: string }) { return <StateFrame icon={<LoaderCircle className="size-7 animate-spin" />} title={label} description="Mohon tunggu, data terbaru sedang dimuat." />; }
export function EmptyState({ title = 'Belum ada data', description = 'Data baru akan muncul di sini jika sudah tersedia.' }: { title?: string; description?: string }) { return <StateFrame icon={<Inbox className="size-7" />} title={title} description={description} />; }
export function ErrorState({ title = 'Terjadi kesalahan', description = 'Coba lagi, atau hubungi admin jika masalah berlanjut.' }: { title?: string; description?: string }) { return <StateFrame icon={<AlertCircle className="size-7 text-red-600" />} title={title} description={description} />; }
