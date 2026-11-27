'use client';

import { useState } from 'react';

import { Button, type ButtonProps } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

export function ConfirmAction({ label, title, description, pending, onConfirm, variant = 'default' }: { label: string; title: string; description: string; pending: boolean; onConfirm: () => Promise<void>; variant?: ButtonProps['variant'] }) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button size="sm" variant={variant}>{label}</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader><DialogFooter><DialogClose asChild><Button variant="outline" disabled={pending}>Batal</Button></DialogClose><Button variant={variant} disabled={pending} onClick={() => { void onConfirm().then(() => setOpen(false)); }}>{pending ? 'Memproses…' : 'Ya, lanjutkan'}</Button></DialogFooter></DialogContent></Dialog>;
}

/**
 * A confirmation that also asks for a reason. `option` adds one opt-in checkbox (unchecked
 * each time the dialog opens); its state reaches `onConfirm` as the second argument.
 * `confirmText`, for actions that erase data, must be typed exactly before it can run.
 */
export function ReasonAction({ label, title, description, pending, onConfirm, variant = 'default', option, confirmText }: { label: string; title: string; description: string; pending: boolean; onConfirm: (reason: string, optionChecked: boolean) => Promise<void>; variant?: ButtonProps['variant']; option?: { label: string; hint: string }; confirmText?: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [optionChecked, setOptionChecked] = useState(false);
  const confirmed = confirmText === undefined || typed.trim() === confirmText.trim();
  return <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (next) { setOptionChecked(false); setTyped(''); } }}><DialogTrigger asChild><Button size="sm" variant={variant}>{label}</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>{option ? <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"><input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-700" checked={optionChecked} onChange={(event) => setOptionChecked(event.target.checked)} /><span><span className="block font-semibold text-slate-900">{option.label}</span><span className="mt-0.5 block text-slate-600">{option.hint}</span></span></label> : null}<Textarea aria-label="Alasan" placeholder="Tulis alasannya (dicatat di log)" value={reason} onChange={(event) => setReason(event.target.value)} />{confirmText !== undefined ? <label className="block space-y-1.5 text-sm text-slate-700"><span>Ketik <strong className="font-semibold text-slate-900">{confirmText}</strong> untuk memastikan</span><Input aria-label="Ketik untuk memastikan" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} /></label> : null}<DialogFooter><DialogClose asChild><Button variant="outline" disabled={pending}>Batal</Button></DialogClose><Button variant={variant} disabled={pending || reason.trim().length < 3 || !confirmed} onClick={() => { void onConfirm(reason, optionChecked).then(() => { setReason(''); setTyped(''); setOpen(false); }); }}>{pending ? 'Memproses…' : 'Ya, lanjutkan'}</Button></DialogFooter></DialogContent></Dialog>;
}
