import { TOAST_DURATION_MS } from "../utils/toast";

export type ToastColor = "primary" | "secondary" | "success" | "info" | "warning" | "error" | "neutral";

export type ToastAction = {
  label: string;
  onClick: () => void | Promise<void>;
};

export type AppToast = {
  id: string;
  title?: string;
  description?: string;
  color?: ToastColor;
  duration?: number;
  open?: boolean;
  action?: ToastAction;
};

export type ToastInput = Omit<Partial<AppToast>, "id"> & { title?: string };

let dismissTimer: ReturnType<typeof setTimeout> | null = null;

const clearDismissTimer = () => {
  if (dismissTimer) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
};

export const useToast = () => {
  const toasts = useState<AppToast[]>("toasts", () => []);

  const scheduleDismiss = (duration: number) => {
    clearDismissTimer();
    if (duration > 0) {
      dismissTimer = setTimeout(() => {
        toasts.value = [];
        dismissTimer = null;
      }, duration);
    }
  };

  const add = (input: ToastInput = {}) => {
    const color = input.color ?? "primary";
    const title = input.title ?? "";
    const duration = TOAST_DURATION_MS;
    const current = toasts.value[0];
    const merged =
      current &&
      current.title === title &&
      current.color === color &&
      current.description === input.description;
    const toast: AppToast = {
      ...input,
      id: merged ? current.id : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title,
      color,
      duration,
      open: true,
    };
    toasts.value = [toast];
    scheduleDismiss(duration);
    return toast;
  };

  const update = (id: string, patch: Partial<AppToast>) => {
    toasts.value = toasts.value.map((toast) =>
      toast.id === id ? { ...toast, ...patch } : toast
    );
  };

  const remove = (id?: string) => {
    clearDismissTimer();
    toasts.value = id ? toasts.value.filter((toast) => toast.id !== id) : [];
  };

  const clear = () => {
    remove();
  };

  return { toasts, add, update, remove, clear };
};
