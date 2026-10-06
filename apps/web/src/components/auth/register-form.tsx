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

  async function onSubmit(values: RegisterRequest) {
    setError(null);
    try {
      await register(values);
      router.replace(next?.startsWith('/') ? next : '/communities');
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Gagal mendaftar. Periksa koneksi lalu coba lagi.');
    }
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
