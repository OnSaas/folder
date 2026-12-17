export const CRON_FIELD_COUNT = 5;

export const CRON_FIELD_RANGES = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7 },
] as const;

export type CronFieldIssue = "empty" | "syntax" | "range" | "order" | "step";

const PART = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/;

export function splitCron(expr?: string | null): string[] {
  const parts = String(expr ?? "").trim().split(/\s+/).filter(Boolean).slice(0, CRON_FIELD_COUNT);
  while (parts.length < CRON_FIELD_COUNT) parts.push("*");
  return parts;
}

export function joinCron(fields: readonly string[]): string {
  return fields.map(field => String(field ?? "").trim()).join(" ");
}

export function cronFieldIssue(field: string, index: number): CronFieldIssue | null {
  const range = CRON_FIELD_RANGES[index];
  if (!range) return "syntax";
  const value = String(field ?? "").trim();
  if (!value) return "empty";
  for (const item of value.split(",")) {
    const match = PART.exec(item.trim());
    if (!match) return "syntax";
    const [, base, stepRaw] = match;
    if (stepRaw !== undefined && (!Number.isSafeInteger(Number(stepRaw)) || Number(stepRaw) < 1)) return "step";
    if (base === "*") continue;
    const [startRaw, endRaw] = base.split("-");
    const start = Number(startRaw);
    const end = endRaw === undefined ? start : Number(endRaw);
    if (start < range.min || start > range.max || end < range.min || end > range.max) return "range";
    if (start > end) return "order";
  }
  return null;
}

export function cronIssues(fields: readonly string[]): (CronFieldIssue | null)[] {
  return CRON_FIELD_RANGES.map((_, index) => cronFieldIssue(fields[index] ?? "", index));
}

export function cronFieldsValid(fields: readonly string[]): boolean {
  return cronIssues(fields).every(issue => issue === null);
}
