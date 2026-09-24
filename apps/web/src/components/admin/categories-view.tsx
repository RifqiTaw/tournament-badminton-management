'use client';

import { createCategoryRequestSchema, type AdminCategoryDetail } from '@tournament/contracts';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
import { useAuth } from '@/components/auth/auth-provider';
import { PageHeading } from '@/components/page-heading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { adminApi } from '@/lib/api/admin';

export function CategoriesView({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(() => adminApi.categories.list(api, tournamentId).then((result) => result.data), [api, tournamentId]);
  const mutation = useAdminMutation();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', code: '', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: '2', maxTeams: '', displayOrder: '0' });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createCategoryRequestSchema.safeParse({ ...form, minTeams: Number(form.minTeams), maxTeams: form.maxTeams ? Number(form.maxTeams) : undefined, displayOrder: Number(form.displayOrder) });
    if (!parsed.success) { await mutation.run(() => Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid category')), ''); return; }
    const created = await mutation.run(() => adminApi.categories.create(api, tournamentId, parsed.data), 'Category created.');
    if (created) { resource.setData([...(resource.data ?? []), created]); setOpen(false); }
  }

  return <><PageHeading eyebrow="Tournament setup" title="Categories" description="Define singles or doubles competitions and open their configuration and competition workspace." action={<Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button><Plus className="size-4" />New category</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>Create category</DialogTitle><DialogDescription>The server supplies a contract-valid default configuration for the selected format.</DialogDescription></DialogHeader><form className="space-y-4" onSubmit={submit}><div className="grid gap-4 sm:grid-cols-2"><Field label="Name"><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value, code: form.code || event.target.value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 12) })} /></Field><Field label="Code"><Input value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value.toUpperCase() })} /></Field><Field label="Discipline"><select className={selectClassName} value={form.discipline} onChange={(event) => setForm({ ...form, discipline: event.target.value })}><option value="SINGLES">Singles</option><option value="DOUBLES">Doubles</option></select></Field><Field label="Format"><select className={selectClassName} value={form.format} onChange={(event) => setForm({ ...form, format: event.target.value })}><option value="GROUP_KNOCKOUT">Group + knockout</option><option value="SINGLE_ELIMINATION">Single elimination</option></select></Field><Field label="Minimum teams"><Input min="2" type="number" value={form.minTeams} onChange={(event) => setForm({ ...form, minTeams: event.target.value })} /></Field><Field label="Maximum teams" hint="Optional"><Input min="2" type="number" value={form.maxTeams} onChange={(event) => setForm({ ...form, maxTeams: event.target.value })} /></Field></div><Feedback error={mutation.error} success={mutation.success} /><Button className="w-full" disabled={mutation.pending}>{mutation.pending ? 'Creating…' : 'Create category'}</Button></form></DialogContent></Dialog>} />{resource.loading ? <LoadingState label="Loading categories…" /> : resource.error ? <ErrorState description={errorMessage(resource.error)} /> : resource.data?.length === 0 ? <EmptyState title="No categories" description="Create a category before registration can open." /> : <div className="grid gap-4 md:grid-cols-2">{resource.data?.map((category) => <CategoryCard key={category.id} category={category} />)}</div>}</>;
}

function CategoryCard({ category }: { category: AdminCategoryDetail }) {
  return <Card><CardHeader><div className="flex items-start justify-between gap-3"><div><CardTitle>{category.name}</CardTitle><CardDescription>{category.code} · {category.discipline} · {category.format.replaceAll('_', ' ')}</CardDescription></div><Badge variant="outline">{category.status.replaceAll('_', ' ')}</Badge></div></CardHeader><CardContent><div className="mb-4 grid grid-cols-3 gap-2 text-center text-sm"><Metric label="Teams" value={category.confirmedTeams} /><Metric label="Minimum" value={category.minTeams} /><Metric label="Maximum" value={category.maxTeams ?? '—'} /></div><Button asChild className="w-full"><Link href={`/admin/categories/${category.id}`}>Open category</Link></Button></CardContent></Card>;
}
function Metric({ label, value }: { label: string; value: string | number }) { return <div className="rounded-lg bg-slate-50 p-2"><p className="text-xs text-slate-500">{label}</p><p className="font-semibold">{value}</p></div>; }
