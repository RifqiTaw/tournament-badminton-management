'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { loginRequestSchema, type LoginRequest } from '@tournament/contracts';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '@/components/ui/button';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { ApiClientError } from '@/lib/api/client';

import { useAuth } from './auth-provider';

export function LoginForm() {
  const { login } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<LoginRequest>({ resolver: zodResolver(loginRequestSchema), defaultValues: { email: '', password: '' } });
  const next = searchParams.get('next');
  const registerHref = next ? `/register?next=${encodeURIComponent(next)}` : '/register';

  async function onSubmit(values: LoginRequest) {
    setError(null);
    try {
      await login(values);
      router.replace(next?.startsWith('/') ? next : '/communities');
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to sign in. Check the API connection and try again.');
    }
  }

  return <Form {...form}><form className="space-y-5" onSubmit={form.handleSubmit(onSubmit)}><FormField control={form.control} name="email" render={({ field }) => <FormItem><FormLabel>Email</FormLabel><FormControl><Input autoComplete="email" type="email" {...field} /></FormControl><FormMessage /></FormItem>} /><FormField control={form.control} name="password" render={({ field }) => <FormItem><FormLabel>Password</FormLabel><FormControl><Input autoComplete="current-password" type="password" {...field} /></FormControl><FormMessage /></FormItem>} />{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}<Button className="w-full" disabled={form.formState.isSubmitting} type="submit">{form.formState.isSubmitting ? 'Signing in…' : 'Sign in'}</Button><p className="text-center text-sm text-slate-500">Don&apos;t have an account? <Link className="font-semibold text-emerald-700 hover:underline" href={registerHref}>Register</Link></p></form></Form>;
}
