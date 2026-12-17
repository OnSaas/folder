/** Every toast stays up for the same ten seconds. Callers cannot shorten it. */
export const TOAST_DURATION_MS = 10_000;

export type ToastColor = "primary" | "secondary" | "success" | "info" | "warning" | "error" | "neutral";

const TOAST_ICONS: Record<ToastColor, string> = {
  primary: "lucide:info",
  secondary: "lucide:info",
  success: "lucide:check",
  info: "lucide:info",
  warning: "lucide:message-circle-warning",
  error: "lucide:alert-circle",
  neutral: "lucide:info",
};

const TOAST_ICON_CLASSES: Record<ToastColor, string> = {
  primary: "text-primary",
  secondary: "text-muted",
  success: "text-success",
  info: "text-info",
  warning: "text-warning",
  error: "text-error",
  neutral: "text-muted",
};

export const toastIcon = (color?: ToastColor): string => TOAST_ICONS[color ?? "primary"] ?? TOAST_ICONS.primary;

export const toastIconClass = (color?: ToastColor): string => TOAST_ICON_CLASSES[color ?? "primary"] ?? TOAST_ICON_CLASSES.primary;

export const toastA11y = (color?: ToastColor) =>
  color === "error"
    ? { role: "alert" as const, live: "assertive" as const }
    : { role: "status" as const, live: "polite" as const };
