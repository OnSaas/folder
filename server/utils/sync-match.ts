export function globToRegExp(pattern: string) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

export function isExcluded(path: string, name: string, excludes: string[]) {
  return excludes.some((raw) => {
    const pattern = String(raw || "").trim();
    if (!pattern) return false;
    const re = globToRegExp(pattern);
    return re.test(name) || re.test(path) || re.test(path.split("/").pop() || "");
  });
}

export function isIncluded(path: string, name: string, includes?: string[]) {
  if (!includes || includes.length === 0) return true;
  return includes.some((raw) => {
    const pattern = String(raw || "").trim();
    if (!pattern) return false;
    const re = globToRegExp(pattern);
    return re.test(name) || re.test(path) || re.test(path.split("/").pop() || "");
  });
}

export type CopySourceMeta = { size: number; updatedAt: number; etag?: string };

export function shouldCopy(
  conflict: "overwrite" | "skip" | "newer",
  source: CopySourceMeta,
  dest: { size: number; updatedAt: number; etag?: string } | null
) {
  if (!dest) return true;
  if (conflict === "overwrite") return true;
  if (conflict === "skip") return false;
  if (source.etag && dest.etag && source.etag === dest.etag) return false;
  return source.updatedAt > dest.updatedAt;
}

function fieldMatches(field: string, value: number) {
  if (field === "*") return true;
  return field.split(",").some((part) => {
    const [range, stepRaw] = part.split("/");
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!Number.isFinite(step) || step < 1) return false;
    if (range === "*") return value % step === 0;
    if (range.includes("-")) {
      const [start, end] = range.split("-").map(Number);
      if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
      return value >= start && value <= end && (value - start) % step === 0;
    }
    const n = Number(range);
    return Number.isFinite(n) && value === n;
  });
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string) {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  const options: Intl.DateTimeFormatOptions = {
    timeZone,
    hour12: false,
    minute: "2-digit",
    hour: "2-digit",
    day: "2-digit",
    month: "2-digit",
    weekday: "short",
    year: "numeric",
  };
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", options);
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
  }
  formatterCache.set(timeZone, formatter);
  return formatter;
}

export function zonedParts(date: Date, timeZone = "UTC") {
  const parts = formatterFor(timeZone || "UTC").formatToParts(date);
  const read = (type: string) => parts.find((part) => part.type === type)?.value || "";
  const weekday = WEEKDAYS.indexOf(read("weekday"));
  let hour = Number(read("hour"));
  if (hour === 24) hour = 0;
  return {
    minute: Number(read("minute")),
    hour,
    day: Number(read("day")),
    month: Number(read("month")),
    weekday: weekday < 0 ? date.getUTCDay() : weekday,
  };
}

export function cronMatches(expr: string, date: Date, timeZone = "UTC") {
  const parts = String(expr || "").trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minute, hour, dom, month, dow] = parts;
  const local = zonedParts(date, timeZone);
  return (
    fieldMatches(minute, local.minute) &&
    fieldMatches(hour, local.hour) &&
    fieldMatches(dom, local.day) &&
    fieldMatches(month, local.month) &&
    fieldMatches(dow, local.weekday)
  );
}

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const CRON_SEARCH_MINUTES = DAY_MINUTES * 370;

function nextUtcCronRun(fields: string[], start: number) {
  const [minute, hour, dom, month, dow] = fields;
  const minutes = Array.from({ length: 60 }, (_, value) => value).filter(value => fieldMatches(minute, value));
  const hours = Array.from({ length: 24 }, (_, value) => value).filter(value => fieldMatches(hour, value));
  if (!minutes.length || !hours.length) return undefined;
  const dayMs = DAY_MINUTES * MINUTE_MS;
  const end = start + CRON_SEARCH_MINUTES * MINUTE_MS;
  for (let day = Math.floor(start / dayMs) * dayMs; day < end; day += dayMs) {
    const date = new Date(day);
    if (!fieldMatches(dom, date.getUTCDate()) || !fieldMatches(month, date.getUTCMonth() + 1) ||
        !fieldMatches(dow, date.getUTCDay())) continue;
    for (const h of hours) {
      for (const m of minutes) {
        const candidate = day + (h * 60 + m) * MINUTE_MS;
        if (candidate >= start && candidate < end) return candidate;
      }
    }
  }
}

export function nextRunAt(
  schedule: { kind: string; everyMinutes?: number; expr?: string; tz?: string },
  from: number
) {
  if (schedule.kind === "manual") return undefined;
  if (schedule.kind === "interval") {
    const minutes = Math.max(1, Number(schedule.everyMinutes) || 60);
    return from + minutes * 60_000;
  }
  if (schedule.kind === "cron" && schedule.expr) {
    const tz = schedule.tz || "UTC";
    const fields = String(schedule.expr).trim().split(/\s+/);
    if (fields.length !== 5) return undefined;
    const start = Math.ceil(from / MINUTE_MS) * MINUTE_MS;
    if (formatterFor(tz).resolvedOptions().timeZone === "UTC") return nextUtcCronRun(fields, start);
    const [minute, hour, dom, month, dow] = fields;
    for (let i = 0; i < CRON_SEARCH_MINUTES; i++) {
      const ts = start + i * MINUTE_MS;
      const local = zonedParts(new Date(ts), tz);
      if (fieldMatches(minute, local.minute) && fieldMatches(hour, local.hour) &&
          fieldMatches(dom, local.day) && fieldMatches(month, local.month) &&
          fieldMatches(dow, local.weekday)) return ts;
    }
  }
  return undefined;
}
