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
import { categoryFormatText, categoryStatusLabel, disciplineLabel } from '@/lib/labels';

export function CategoriesView({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(() => adminApi.categories.list(api, tournamentId).then((result) => result.data), [api, tournamentId]);
  const mutation = useAdminMutation();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', code: '', discipline: 'SINGLES', competitionMode: 'INDIVIDUAL', rosterSize: '4', teamMatchFormat: 'NORMAL', relayCheckpoints: '', minTeams: '2', maxTeams: '', displayOrder: '0' });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    // No format here: like a category imported from TMS, it is picked afterwards in "Format & aturan".
    const parsed = createCategoryRequestSchema.safeParse({
      ...form,
      teamMatchFormat: form.competitionMode === 'TEAM' ? form.teamMatchFormat : undefined,
      relayCheckpoints: form.competitionMode === 'TEAM' && form.teamMatchFormat === 'RELAY' && form.relayCheckpoints.trim() ? form.relayCheckpoints.split(',').map(Number) : undefined,
      rosterSize: form.competitionMode === 'TEAM' ? Number(form.rosterSize) : undefined,
      minTeams: Number(form.minTeams),
      maxTeams: form.maxTeams ? Number(form.maxTeams) : undefined,
      displayOrder: Number(form.displayOrder),
    });
    if (!parsed.success) { await mutation.run(() => Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Data kategori tidak valid')), ''); return; }
    const created = await mutation.run(() => adminApi.categories.create(api, tournamentId, parsed.data), 'Kategori dibuat. Pilih formatnya di tab Format & aturan.');
    if (created) { resource.setData([...(resource.data ?? []), created]); setOpen(false); }
  }

  return <><PageHeading eyebrow="Persiapan turnamen" title="Kategori" description="Buat kategori tunggal atau ganda, lalu buka untuk mengatur format, pendaftaran, dan pertandingannya." action={<Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button><Plus className="size-4" />Kategori baru</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>Buat kategori</DialogTitle><DialogDescription>Format pertandingan (fase grup, sistem gugur, atau keduanya) dipilih setelah kategori dibuat, di tab Format & aturan.</DialogDescription></DialogHeader><form className="space-y-4" onSubmit={submit}><div className="grid gap-4 sm:grid-cols-2"><Field label="Nama"><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value, code: form.code || event.target.value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 12) })} /></Field><Field label="Kode" hint="Huruf besar, angka, atau garis bawah. Maks. 12 karakter."><Input value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value.toUpperCase() })} /></Field><Field label="Jenis"><select className={selectClassName} value={form.discipline} onChange={(event) => setForm({ ...form, discipline: event.target.value })}><option value="SINGLES">Tunggal</option><option value="DOUBLES">Ganda</option></select></Field><Field label="Mode kompetisi" hint={form.competitionMode === 'TEAM' ? 'Beregu mendaftar lewat skuad tim. Pilih normal atau estafet.' : undefined}><select className={selectClassName} value={form.competitionMode} onChange={(event) => setForm({ ...form, competitionMode: event.target.value })}><option value="INDIVIDUAL">Perorangan</option><option value="TEAM">Beregu</option></select></Field>{form.competitionMode === 'TEAM' && <Field label="Ukuran skuad" hint="Jumlah pemain tepat yang harus didaftarkan per tim."><Input min="1" type="number" value={form.rosterSize} onChange={(event) => setForm({ ...form, rosterSize: event.target.value })} /></Field>}<>{form.competitionMode === 'TEAM' && <><Field label="Format beregu"><select className={selectClassName} value={form.teamMatchFormat} onChange={(event) => setForm({ ...form, teamMatchFormat: event.target.value })}><option value="NORMAL">Normal ? partai</option><option value="RELAY">Estafet ? skor kumulatif</option></select></Field>{form.teamMatchFormat === 'RELAY' && <Field label="Checkpoint estafet" hint="Pisahkan dengan koma, misalnya 20,40,60"><Input value={form.relayCheckpoints} onChange={(event) => setForm({ ...form, relayCheckpoints: event.target.value })} /></Field>}</>}</><Field label="Minimal tim"><Input min="2" type="number" value={form.minTeams} onChange={(event) => setForm({ ...form, minTeams: event.target.value })} /></Field><Field label="Maksimal tim" hint="Opsional"><Input min="2" type="number" value={form.maxTeams} onChange={(event) => setForm({ ...form, maxTeams: event.target.value })} /></Field></div><Feedback error={mutation.error} success={mutation.success} /><Button className="w-full" disabled={mutation.pending}>{mutation.pending ? 'Membuat…' : 'Buat kategori'}</Button></form></DialogContent></Dialog>} />{resource.loading ? <LoadingState label="Memuat kategori…" /> : resource.error ? <ErrorState description={errorMessage(resource.error)} /> : resource.data?.length === 0 ? <EmptyState title="Belum ada kategori" description="Buat kategori sebelum pendaftaran dibuka." /> : <div className="grid gap-4 md:grid-cols-2">{resource.data?.map((category) => <CategoryCard key={category.id} category={category} />)}</div>}</>;
}

function CategoryCard({ category }: { category: AdminCategoryDetail }) {
  return <Card><CardHeader><div className="flex items-start justify-between gap-3"><div><CardTitle>{category.name}</CardTitle><CardDescription>{category.code} · {disciplineLabel[category.discipline]} · {categoryFormatText(category)}</CardDescription></div><div className="flex flex-col items-end gap-1"><Badge variant="outline">{categoryStatusLabel[category.status]}</Badge>{category.competitionMode === 'TEAM' && <Badge variant="outline">Beregu</Badge>}{!category.formatChosen && <Badge variant="destructive">Format belum dipilih</Badge>}</div></div></CardHeader><CardContent><div className="mb-4 grid grid-cols-3 gap-2 text-center text-sm"><Metric label="Tim" value={category.confirmedTeams} /><Metric label="Minimal" value={category.minTeams} /><Metric label="Maksimal" value={category.maxTeams ?? '—'} /></div><Button asChild className="w-full"><Link href={category.formatChosen ? `/admin/categories/${category.id}` : `/admin/categories/${category.id}?tab=configuration`}>{category.formatChosen ? 'Buka kategori' : 'Pilih format'}</Link></Button></CardContent></Card>;
}
function Metric({ label, value }: { label: string; value: string | number }) { return <div className="rounded-lg bg-slate-50 p-2"><p className="text-xs text-slate-500">{label}</p><p className="font-semibold">{value}</p></div>; }
