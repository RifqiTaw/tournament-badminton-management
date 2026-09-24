'use client';

import * as LabelPrimitive from '@radix-ui/react-label';
import { Slot } from '@radix-ui/react-slot';
import { createContext, useContext, useId, type HTMLAttributes } from 'react';
import { Controller, FormProvider, useFormContext, type ControllerProps, type FieldPath, type FieldValues } from 'react-hook-form';

import { cn } from '@/lib/utils';

export const Form = FormProvider;
const FieldContext = createContext<{ name: string }>({ name: '' });
const ItemContext = createContext<{ id: string }>({ id: '' });

export function FormField<T extends FieldValues, N extends FieldPath<T>>(props: ControllerProps<T, N>) {
  return <FieldContext.Provider value={{ name: props.name }}><Controller {...props} /></FieldContext.Provider>;
}

export function FormItem({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  const id = useId();
  return <ItemContext.Provider value={{ id }}><div className={cn('space-y-2', className)} {...props} /></ItemContext.Provider>;
}

function useFormField() {
  const field = useContext(FieldContext);
  const item = useContext(ItemContext);
  const { getFieldState, formState } = useFormContext();
  const state = getFieldState(field.name, formState);
  return { ...state, formItemId: `${item.id}-item`, formMessageId: `${item.id}-message` };
}

export function FormLabel({ className, ...props }: React.ComponentProps<typeof LabelPrimitive.Root>) {
  const { error, formItemId } = useFormField();
  return <LabelPrimitive.Root htmlFor={formItemId} className={cn('text-sm font-medium', error && 'text-red-700', className)} {...props} />;
}

export function FormControl(props: React.ComponentProps<typeof Slot>) {
  const { error, formItemId, formMessageId } = useFormField();
  return <Slot id={formItemId} aria-invalid={Boolean(error)} aria-describedby={error ? formMessageId : undefined} {...props} />;
}

export function FormMessage({ className, children, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  const { error, formMessageId } = useFormField();
  const body = error?.message ? String(error.message) : children;
  if (!body) return null;
  return <p id={formMessageId} className={cn('text-sm text-red-700', className)} {...props}>{body}</p>;
}
