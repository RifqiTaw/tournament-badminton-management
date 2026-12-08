'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { registerRequestSchema, type RegisterRequest } from '@tournament/contracts';
import { ArrowRight, LockKeyhole, Mail, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '@/components/ui/button';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { ApiClientError } from '@/lib/api/client';

import { FormError, IconInput, PasswordInput } from './auth-fields';
import { useAuth } from './auth-provider';

export function RegisterForm() {
  const { register } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<RegisterRequest>({ resolver: zodResolver(registerRequestSchema), defaultValues: { email: '', password: '', fullName: '' } });
  const next = searchParams.get('next');
  const loginHref = next ? `/login?next=${encodeURIComponent(next)}` : '/login';
  const invitationToken = next?.match(/^\/invitations\/([^/?#]+)$/)?.[1];

  async function onSubmit(values: RegisterRequest) {
    setError(null);
    try {
      await register({ ...values, invitationToken });
      router.replace(next?.startsWith('/') ? next : '/communities');
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Gagal mendaftar. Periksa koneksi lalu coba lagi.');
    }
  }

  // Accounts are for event staff: without an invitation link there is nothing to fill in.
  if (!invitationToken) {
    return (
      <div className="space-y-4">
        <p className="rounded-xl bg-slate-50 p-4 text-sm leading-6 text-slate-600">
          Akun hanya dibuat lewat link undangan. Minta panitia atau pemilik komunitas mengundang alamat email Anda, lalu buka link tersebut.
        </p>
        <Button asChild className="h-11 w-full rounded-xl"><Link href={loginHref}>Masuk</Link></Button>
      </div>
    );
  }

  return (
    <Form {...form}>
      <form className="space-y-5" onSubmit={form.handleSubmit(onSubmit)}>
        <FormField control={form.control} name="fullName" render={({ field }) => (
          <FormItem>
            <FormLabel>Nama lengkap</FormLabel>
            <FormControl><IconInput icon={UserRound} autoComplete="name" placeholder="Nama sesuai identitas" {...field} /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        <FormField control={form.control} name="email" render={({ field }) => (
          <FormItem>
            <FormLabel>Email</FormLabel>
            <FormControl><IconInput icon={Mail} autoComplete="email" type="email" placeholder="nama@email.com" {...field} /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        <FormField control={form.control} name="password" render={({ field }) => (
          <FormItem>
            <FormLabel>Kata sandi</FormLabel>
            <FormControl><PasswordInput icon={LockKeyhole} autoComplete="new-password" placeholder="Minimal 8 karakter" {...field} /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        <FormError message={error} />
        <Button className="h-11 w-full rounded-xl" disabled={form.formState.isSubmitting} type="submit">
          {form.formState.isSubmitting ? 'Membuat akun…' : <>Buat akun<ArrowRight className="size-4" /></>}
        </Button>
        <p className="text-center text-sm text-slate-500">
          Sudah punya akun?{' '}
          <Link className="font-semibold text-brand-700 hover:underline" href={loginHref}>Masuk</Link>
        </p>
      </form>
    </Form>
  );
}
