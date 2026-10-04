'use client';

import { useState } from 'react';

import { Button, type ButtonProps } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';

export function ConfirmAction({ label, title, description, pending, onConfirm, variant = 'default' }: { label: string; title: string; description: string; pending: boolean; onConfirm: () => Promise<void>; variant?: ButtonProps['variant'] }) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button size="sm" variant={variant}>{label}</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader><DialogFooter><DialogClose asChild><Button variant="outline" disabled={pending}>Batal</Button></DialogClose><Button variant={variant} disabled={pending} onClick={() => { void onConfirm().then(() => setOpen(false)); }}>{pending ? 'Memproses…' : 'Ya, lanjutkan'}</Button></DialogFooter></DialogContent></Dialog>;
}

export function ReasonAction({ label, title, description, pending, onConfirm, variant = 'default' }: { label: string; title: string; description: string; pending: boolean; onConfirm: (reason: string) => Promise<void>; variant?: ButtonProps['variant'] }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return <Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button size="sm" variant={variant}>{label}</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader><Textarea aria-label="Alasan" placeholder="Tulis alasannya (dicatat di log)" value={reason} onChange={(event) => setReason(event.target.value)} /><DialogFooter><DialogClose asChild><Button variant="outline" disabled={pending}>Batal</Button></DialogClose><Button variant={variant} disabled={pending || reason.trim().length < 3} onClick={() => { void onConfirm(reason).then(() => { setReason(''); setOpen(false); }); }}>{pending ? 'Memproses…' : 'Ya, lanjutkan'}</Button></DialogFooter></DialogContent></Dialog>;
}
