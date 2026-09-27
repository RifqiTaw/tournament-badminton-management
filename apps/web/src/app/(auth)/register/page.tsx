import { Suspense } from 'react';

import { RegisterForm } from '@/components/auth/register-form';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const metadata = { title: 'Create account' };

export default function RegisterPage() {
  return <main className="grid min-h-screen place-items-center bg-slate-950 p-4"><Card className="w-full max-w-md"><CardHeader><p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">CourtControl</p><CardTitle>Create your account</CardTitle><CardDescription>Register, then create or join a community to start managing tournaments.</CardDescription></CardHeader><CardContent><Suspense fallback={<p className="text-sm text-slate-500">Preparing registration…</p>}><RegisterForm /></Suspense></CardContent></Card></main>;
}
