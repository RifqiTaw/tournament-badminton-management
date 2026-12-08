'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { loginRequestSchema, type LoginRequest } from '@tournament/contracts';
import { ArrowRight, LockKeyhole, Mail } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '@/components/ui/button';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { ApiClientError } from '@/lib/api/client';

import { FormError, IconInput, PasswordInput } from './auth-fields';
import { useAuth } from './auth-provider';

export function LoginForm() {
  const { login } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<LoginRequest>({ resolver: zodResolver(loginRequestSchema), defaultValues: { email: '', password: '' } });
  const next = searchParams.get('next');
  // Only someone who came from an invitation link can create an account.
  const registerHref = next?.startsWith('/invitations/') ? `/register?next=${encodeURIComponent(next)}` : null;

  async function onSubmit(values: LoginRequest) {
    setError(null);
    try {
      await login(values);
      router.replace(next?.startsWith('/') ? next : '/communities');
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Gagal masuk. Periksa koneksi lalu coba lagi.');
    }
  }

  return (
    <Form {...form}>
      <form className="space-y-5" onSubmit={form.handleSubmit(onSubmit)}>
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
            <FormControl><PasswordInput icon={LockKeyhole} autoComplete="current-password" placeholder="••••••••" {...field} /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        <FormError message={error} />
        <Button className="h-11 w-full rounded-xl" disabled={form.formState.isSubmitting} type="submit">
          {form.formState.isSubmitting ? 'Masuk…' : <>Masuk<ArrowRight className="size-4" /></>}
        </Button>
        <p className="text-center text-sm text-slate-500">
          Belum punya akun?{' '}
          {registerHref
            ? <Link className="font-semibold text-brand-700 hover:underline" href={registerHref}>Daftar sekarang</Link>
            : 'Minta undangan dari panitia.'}
        </p>
      </form>
    </Form>
  );
}
