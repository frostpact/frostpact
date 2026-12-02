import { create } from 'zustand';
import { withShallow } from './shallow';

export type ToastKind = 'success' | 'info' | 'warning' | 'error';
export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  text?: string;
}

interface ToastState {
  toasts: Toast[];
  toast: (t: Omit<Toast, 'id'>) => void;
  dismissToast: (id: number) => void;
}

let seq = 1;
const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  toast: (t) => {
    const id = seq++;
    set((s) => ({ toasts: [...s.toasts, { ...t, id }] }));
    setTimeout(() => get().dismissToast(id), 3800);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/** The toasts of every area (shared/ never imports from admin/): admin's feedback() adds them here. */
export const useToasts = withShallow(useToastStore);
