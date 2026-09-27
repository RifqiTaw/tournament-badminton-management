'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { registerRequestSchema, type RegisterRequest } from '@tournament/contracts';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '@/components/ui/button';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { ApiClientError } from '@/lib/api/client';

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
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to register. Check the API connection and try again.');
    }
  }

  return <Form {...form}><form className="space-y-5" onSubmit={form.handleSubmit(onSubmit)}><FormField control={form.control} name="fullName" render={({ field }) => <FormItem><FormLabel>Full name</FormLabel><FormControl><Input autoComplete="name" {...field} /></FormControl><FormMessage /></FormItem>} /><FormField control={form.control} name="email" render={({ field }) => <FormItem><FormLabel>Email</FormLabel><FormControl><Input autoComplete="email" type="email" {...field} /></FormControl><FormMessage /></FormItem>} /><FormField control={form.control} name="password" render={({ field }) => <FormItem><FormLabel>Password</FormLabel><FormControl><Input autoComplete="new-password" type="password" {...field} /></FormControl><FormMessage /></FormItem>} />{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}<Button className="w-full" disabled={form.formState.isSubmitting} type="submit">{form.formState.isSubmitting ? 'Creating account…' : 'Create account'}</Button><p className="text-center text-sm text-slate-500">Already have an account? <Link className="font-semibold text-emerald-700 hover:underline" href={loginHref}>Sign in</Link></p></form></Form>;
}
