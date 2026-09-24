'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { loginRequestSchema, type LoginRequest } from '@tournament/contracts';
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

  async function onSubmit(values: LoginRequest) {
    setError(null);
    try {
      const user = await login(values);
      const requested = searchParams.get('next');
      router.replace(requested?.startsWith('/') ? requested : user.role === 'ADMIN' ? '/admin' : '/scorer');
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to sign in. Check the API connection and try again.');
    }
  }

  return <Form {...form}><form className="space-y-5" onSubmit={form.handleSubmit(onSubmit)}><FormField control={form.control} name="email" render={({ field }) => <FormItem><FormLabel>Email</FormLabel><FormControl><Input autoComplete="email" type="email" {...field} /></FormControl><FormMessage /></FormItem>} /><FormField control={form.control} name="password" render={({ field }) => <FormItem><FormLabel>Password</FormLabel><FormControl><Input autoComplete="current-password" type="password" {...field} /></FormControl><FormMessage /></FormItem>} />{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}<Button className="w-full" disabled={form.formState.isSubmitting} type="submit">{form.formState.isSubmitting ? 'Signing in…' : 'Sign in'}</Button></form></Form>;
}
