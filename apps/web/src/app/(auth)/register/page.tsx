import { Suspense } from 'react';

import { RegisterForm } from '@/components/auth/register-form';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const metadata = { title: 'Buat akun' };

export default function RegisterPage() {
  return <main className="grid min-h-screen place-items-center bg-slate-950 p-4"><Card className="w-full max-w-md"><CardHeader><p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">CourtControl</p><CardTitle>Buat akun</CardTitle><CardDescription>Daftar, lalu buat atau gabung ke komunitas untuk mulai mengelola turnamen.</CardDescription></CardHeader><CardContent><Suspense fallback={<p className="text-sm text-slate-500">Menyiapkan pendaftaran…</p>}><RegisterForm /></Suspense></CardContent></Card></main>;
}
