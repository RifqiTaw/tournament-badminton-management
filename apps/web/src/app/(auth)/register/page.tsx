import { Suspense } from 'react';

import { AuthLayout } from '@/components/auth/auth-layout';
import { RegisterForm } from '@/components/auth/register-form';

export const metadata = { title: 'Buat akun' };

export default function RegisterPage() {
  return (
    <AuthLayout
      eyebrow="Akun baru"
      title="Buat akun baru"
      description="Daftar, lalu buat atau gabung ke komunitas untuk mulai mengelola turnamen."
    >
      <Suspense fallback={<p className="text-sm text-slate-500">Menyiapkan pendaftaran…</p>}>
        <RegisterForm />
      </Suspense>
    </AuthLayout>
  );
}
