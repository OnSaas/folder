import { CRON_FIELD_RANGES, cronFieldsValid } from "../../shared/utils/cron-fields";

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


export const INVALID_CRON_SCHEDULE = "Invalid cron expression or time zone";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

function formatterFor(timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric",
  });
}

function wallTime(ts: number, formatter: Intl.DateTimeFormat) {
  const values = Object.fromEntries(formatter.formatToParts(ts).map(part => [part.type, Number(part.value)]));
  return Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute);
}

function expandField(field: string, index: number) {
  const { min, max } = CRON_FIELD_RANGES[index];
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [range, stepRaw] = part.split("/");
    const [first, last] = range.split("-").map(Number);
    const start = range === "*" ? min : first;
    const end = range === "*" || (last === undefined && stepRaw) ? max : last ?? first;
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    for (let value = start; value <= end; value += step) {
      values.add(index === 4 && value === 7 ? 0 : value);
    }
  }
  return values;
}

export function parseCron(expr: string, timeZone = "UTC") {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5 || !cronFieldsValid(fields)) return undefined;
  let formatter;
  try {
    formatter = formatterFor(timeZone);
  } catch {
    return undefined;
  }
  const [minutes, hours, days, months, weekdays] = fields.map(expandField);
  const times = [...hours].flatMap(hour => [...minutes].map(minute => hour * 60 + minute)).sort((a, b) => a - b);
  return { times, formatter, matchesDate(date: Date) {
    if (!months.has(date.getUTCMonth() + 1)) return false;
    const day = days.has(date.getUTCDate());
    const week = weekdays.has(date.getUTCDay());
    // Fully unrestricted fields are equivalent to a wildcard, matching the UI.
    if (days.size === 31) return fields[2] === "*" ? week : true;
    if (weekdays.size === 7) return day;
    return day || week;
  } };
}

export function zonedParts(date: Date, timeZone = "UTC") {
  const local = new Date(wallTime(date.getTime(), formatterFor(timeZone)));
  return {
    minute: local.getUTCMinutes(), hour: local.getUTCHours(),
    day: local.getUTCDate(), month: local.getUTCMonth() + 1, weekday: local.getUTCDay(),
  };
}

export function cronMatches(expr: string, date: Date, timeZone = "UTC") {
  const cron = parseCron(expr, timeZone);
  if (!cron) return false;
  const local = new Date(wallTime(date.getTime(), cron.formatter));
  return cron.matchesDate(local) && cron.times.includes(local.getUTCHours() * 60 + local.getUTCMinutes());
}

export function nextRunAt(
  schedule: { kind: string; everyMinutes?: number; expr?: string; tz?: string },
  from: number
) {
  if (schedule.kind === "interval") return from + Math.max(1, Number(schedule.everyMinutes) || 60) * MINUTE_MS;
  if (schedule.kind !== "cron" || !schedule.expr) return undefined;
  const cron = parseCron(schedule.expr, schedule.tz ?? "UTC");
  if (!cron) return undefined;
  const start = Math.ceil(from / MINUTE_MS) * MINUTE_MS;
  const utc = cron.formatter.resolvedOptions().timeZone === "UTC";
  const firstDay = Math.floor(start / DAY_MS) * DAY_MS;
  let best = Infinity;
  // Eight years covers leap-day schedules across a non-leap century year.
  for (let day = firstDay - (utc ? 0 : DAY_MS); day <= firstDay + 8 * 366 * DAY_MS; day += DAY_MS) {
    if (day - (utc ? 0 : DAY_MS) >= best) break;
    if (!cron.matchesDate(new Date(day))) continue;
    // Sample the offsets surrounding a matching local date, then round-trip
    // each candidate. Gaps are skipped and both instants of a fold are eligible.
    const offsets = utc ? [0] : new Set([-1, 0, 1, 2].map(delta => {
      const sample = day + delta * DAY_MS;
      return wallTime(sample, cron.formatter) - sample;
    }));
    for (const offset of offsets) {
      for (const minute of cron.times) {
        const local = day + minute * MINUTE_MS;
        const candidate = local - offset;
        if (candidate < start) continue;
        if (candidate >= best) break;
        if (!utc && wallTime(candidate, cron.formatter) !== local) continue;
        best = candidate;
        break;
      }
    }
  }
  return Number.isFinite(best) ? best : undefined;
}
