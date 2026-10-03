import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { AuthProvider } from '@/components/auth/auth-provider';
import { RealtimeProvider } from '@/components/realtime/realtime-provider';
import { ToastProvider } from '@/components/ui/toast';

import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Badminton Tournament', template: '%s · Badminton Tournament' },
  description: 'Tournament operations, scoring, schedules, standings, and results.',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <html lang="en"><body><ToastProvider><AuthProvider><RealtimeProvider>{children}</RealtimeProvider></AuthProvider></ToastProvider></body></html>;
}
