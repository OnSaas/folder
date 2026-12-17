const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

export type WhenKind =
  | { kind: "empty" }
  | { kind: "now" }
  | { kind: "relative"; unit: "minute" | "hour" | "day"; value: number; future: boolean }
  | { kind: "date"; time: number };

export function classifyWhen(value: unknown, now = Date.now(), { alwaysRelative = false } = {}): WhenKind {
  if (value == null || value === "") return { kind: "empty" };
  const time = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(time)) return { kind: "empty" };
  const delta = time - now;
  const abs = Math.abs(delta);
  if (!alwaysRelative && abs >= WEEK) return { kind: "date", time };
  if (abs < 45_000) return { kind: "now" };
  const future = delta > 0;
  if (abs < HOUR) return { kind: "relative", unit: "minute", value: Math.max(1, Math.round(abs / MINUTE)), future };
  if (abs < DAY) return { kind: "relative", unit: "hour", value: Math.max(1, Math.round(abs / HOUR)), future };
  return { kind: "relative", unit: "day", value: Math.max(1, Math.round(abs / DAY)), future };
}

type Translate = (key: string, params?: Record<string, unknown> | number) => string;

const relativeKey = {
  minute: ["time.minutesAgo", "time.inMinutes"],
  hour: ["time.hoursAgo", "time.inHours"],
  day: ["time.daysAgo", "time.inDays"],
} as const;

export function formatRelative(
  value: unknown,
  t: Translate,
  locale: string,
  now = Date.now(),
  options?: { alwaysRelative?: boolean },
): string {
  const when = classifyWhen(value, now, options);
  if (when.kind === "empty") return "";
  if (when.kind === "now") return t("time.now");
  if (when.kind === "date") {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(when.time);
  }
  const [past, future] = relativeKey[when.unit];
  return t(when.future ? future : past, { n: when.value });
}
