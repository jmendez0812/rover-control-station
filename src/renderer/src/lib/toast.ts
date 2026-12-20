import { useSyncExternalStore } from 'react';
import type { Result } from '@shared/types';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function pushToast(kind: Toast['kind'], text: string, ttlMs = kind === 'error' ? 7000 : 3500): void {
  const t = { id: nextId++, kind, text };
  toasts = [...toasts.slice(-3), t];
  emit();
  setTimeout(() => dismissToast(t.id), ttlMs);
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

/** Report a main-process Result to the operator; returns whether it succeeded. */
export function report<T>(res: Result<T>, success?: string): res is { ok: true; value: T } {
  if (!res.ok) pushToast('error', res.error);
  else if (success) pushToast('success', success);
  return res.ok;
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => toasts
  );
}
