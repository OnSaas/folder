import { cronFieldsValid } from "./cron-fields";

export type CronDescribeTranslate = (key: string, params?: Record<string, unknown> | number) => string;

type CronItem =
  | { type: "star"; step?: number }
  | { type: "range"; start: number; end: number; step?: number }
  | { type: "value"; value: number; step?: number };

interface TimeResult {
  n?: number;
  minutes?: number[];
  hours?: number[];
  minute?: number;
  startHour?: number;
  endHour?: number;
  minuteMin?: number;
  minuteMax?: number;
  times?: string[];
}

interface DateSpec {
  kind: "every-day" | "weekly" | "monthly" | "or";
  months: number[] | null;
  days: number[];
  weekdays: number[];
}

const PART = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/;
const MAX_EXPANDED_TIMES = 12;

function parseField(raw: string): CronItem[] {
  return raw.trim().split(",").map((piece) => {
    const match = PART.exec(piece.trim());
    if (!match) return { type: "star" } as CronItem;
    const [, base, stepRaw] = match;
    const step = stepRaw === undefined ? undefined : Number(stepRaw);
    if (base === "*") return { type: "star", step } as CronItem;
    if (base.includes("-")) {
      const [startRaw, endRaw] = base.split("-");
      return { type: "range", start: Number(startRaw), end: Number(endRaw), step } as CronItem;
    }
    return { type: "value", value: Number(base), step } as CronItem;
  });
}

function expandField(items: CronItem[], min: number, max: number): number[] {
  const values = new Set<number>();
  for (const item of items) {
    if (item.type === "star") {
      const step = item.step ?? 1;
      for (let value = min; value <= max; value += step) values.add(value);
    } else if (item.type === "range") {
      const step = item.step ?? 1;
      for (let value = item.start; value <= item.end; value += step) values.add(value);
    } else if (item.step !== undefined) {
      for (let value = item.value; value <= max; value += item.step) values.add(value);
    } else {
      values.add(item.value);
    }
  }
  return [...values].sort((a, b) => a - b);
}

function weekdayValues(items: CronItem[]): number[] {
  const values = new Set(expandField(items, 0, 7).map(value => (value === 7 ? 0 : value)));
  return [...values].sort((a, b) => a - b);
}

function starStepOf(items: CronItem[]): number | null {
  if (items.length !== 1) return null;
  const item = items[0];
  if (item.type === "star" && item.step !== undefined) return item.step;
  return null;
}

function singleRangeOf(items: CronItem[]): { start: number; end: number } | null {
  if (items.length !== 1) return null;
  const item = items[0];
  if (item.type === "range" && item.step === undefined) return { start: item.start, end: item.end };
  return null;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function clockTime(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

function sameNumbers(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function weekdayKind(values: number[]): "weekdays" | "weekends" | "list" {
  if (sameNumbers(values, [1, 2, 3, 4, 5])) return "weekdays";
  if (sameNumbers(values, [0, 6])) return "weekends";
  return "list";
}

function classifyTime(
  mItems: CronItem[],
  hItems: CronItem[],
  M: number[],
  H: number[],
): TimeResult | null {
  const mAll = M.length === 60;
  const hAll = H.length === 24;

  if (hAll && mAll) return { kind: "every-minute" };

  if (hAll) {
    const minuteStep = starStepOf(mItems);
    if (minuteStep !== null) {
      return minuteStep <= 1
        ? { kind: "every-minute" }
        : { kind: "every-n-minutes", n: minuteStep };
    }
    return { kind: "hourly", minutes: M };
  }

  const hourStep = starStepOf(hItems);
  if (hourStep !== null && hourStep >= 2) {
    if (mAll || starStepOf(mItems) !== null) return null;
    return { kind: "every-n-hours", n: hourStep, minutes: M };
  }

  if (mAll) {
    return { kind: "minute-over-hours", n: 1, hours: H, minuteMin: 0, minuteMax: 59 };
  }

  const minuteStep = starStepOf(mItems);
  if (minuteStep !== null) {
    if (minuteStep <= 1) {
      return { kind: "minute-over-hours", n: 1, hours: H, minuteMin: 0, minuteMax: 59 };
    }
    return {
      kind: "minute-over-hours",
      n: minuteStep,
      hours: H,
      minuteMin: M[0],
      minuteMax: M[M.length - 1],
    };
  }

  const hourRange = singleRangeOf(hItems);
  if (hourRange && M.length === 1) {
    return {
      kind: "hourly-range",
      minute: M[0],
      startHour: hourRange.start,
      endHour: hourRange.end,
    };
  }

  if (H.length * M.length <= MAX_EXPANDED_TIMES) {
    const times: string[] = [];
    for (const hour of H) {
      for (const minute of M) times.push(clockTime(hour, minute));
    }
    times.sort();
    return { kind: "times", times };
  }

  return null;
}

function classifyDate(
  dayRaw: string,
  weekRaw: string,
  dayValues: number[],
  weekValues: number[],
  monthValues: number[],
): DateSpec {
  const months = monthValues.length === 12 ? null : monthValues;
  const dayStar = dayRaw === "*";
  const weekStar = weekRaw === "*";
  const dayAll = dayValues.length === 31;
  const weekAll = weekValues.length === 7;

  if (dayStar) {
    if (weekStar || weekAll) return { kind: "every-day", months, days: [], weekdays: [] };
    return { kind: "weekly", months, days: [], weekdays: weekValues };
  }
  if (dayAll) return { kind: "every-day", months, days: [], weekdays: [] };
  if (weekStar || weekAll) return { kind: "monthly", months, days: dayValues, weekdays: [] };

  return { kind: "or", months, days: dayValues, weekdays: weekValues };
}

function listSeparator(t: CronDescribeTranslate): string {
  return t("settings.syncCronDescListSep");
}

function formatNumbersCompact(values: number[], t: CronDescribeTranslate): string {
  const parts: string[] = [];
  let index = 0;
  while (index < values.length) {
    let end = index;
    while (end + 1 < values.length && values[end + 1] === values[end] + 1) end += 1;
    const length = end - index + 1;
    if (length >= 3) {
      parts.push(t("settings.syncCronDescRange", { start: values[index], end: values[end] }));
    } else {
      for (let cursor = index; cursor <= end; cursor += 1) parts.push(String(values[cursor]));
    }
    index = end + 1;
  }
  return parts.join(listSeparator(t));
}

function formatWeekdays(values: number[], t: CronDescribeTranslate): string {
  return values.map(value => t(`settings.syncCronDescWd${value}`)).join(listSeparator(t));
}

function formatMonths(values: number[], t: CronDescribeTranslate): string {
  return values.map(value => t(`settings.syncCronDescMon${value}`)).join(listSeparator(t));
}

function formatYearDates(months: number[], days: number[], t: CronDescribeTranslate): string {
  const separator = listSeparator(t);
  if (months.length === 1) {
    const month = t(`settings.syncCronDescMon${months[0]}`);
    if (days.length === 1) {
      return t("settings.syncCronDescMonthDay", { month, day: days[0] });
    }
    return t("settings.syncCronDescMonthDays", { month, days: formatNumbersCompact(days, t) });
  }
  if (days.length === 1) {
    return months
      .map(monthValue => t("settings.syncCronDescMonthDay", {
        month: t(`settings.syncCronDescMon${monthValue}`),
        day: days[0],
      }))
      .join(separator);
  }
  if (months.length * days.length <= MAX_EXPANDED_TIMES) {
    const dates: string[] = [];
    for (const monthValue of months) {
      const month = t(`settings.syncCronDescMon${monthValue}`);
      for (const day of days) {
        dates.push(t("settings.syncCronDescMonthDay", { month, day }));
      }
    }
    return dates.join(separator);
  }
  return t("settings.syncCronDescMonthsDays", {
    months: formatMonths(months, t),
    days: formatNumbersCompact(days, t),
  });
}

function weekdayPhrase(values: number[], t: CronDescribeTranslate): string {
  const kind = weekdayKind(values);
  if (kind === "weekdays") return t("settings.syncCronDescPhraseWeekdays");
  if (kind === "weekends") return t("settings.syncCronDescPhraseWeekends");
  return t("settings.syncCronDescPhraseWeekly", { list: formatWeekdays(values, t) });
}

function dateLead(date: DateSpec, t: CronDescribeTranslate): string {
  if (date.kind === "every-day") {
    if (date.months) {
      return t("settings.syncCronDescLeadDailyInMonths", { months: formatMonths(date.months, t) });
    }
    return t("settings.syncCronDescLeadEveryDay");
  }

  if (date.kind === "weekly") {
    const months = date.months ? formatMonths(date.months, t) : null;
    const kind = weekdayKind(date.weekdays);
    if (kind === "weekdays") {
      return months
        ? t("settings.syncCronDescLeadWeekdaysInMonths", { months })
        : t("settings.syncCronDescLeadWeekdays");
    }
    if (kind === "weekends") {
      return months
        ? t("settings.syncCronDescLeadWeekendsInMonths", { months })
        : t("settings.syncCronDescLeadWeekends");
    }
    const list = formatWeekdays(date.weekdays, t);
    return months
      ? t("settings.syncCronDescLeadWeeklyInMonths", { list, months })
      : t("settings.syncCronDescLeadWeekly", { list });
  }

  if (date.kind === "monthly") {
    if (date.months) {
      return t("settings.syncCronDescLeadYearly", {
        dates: formatYearDates(date.months, date.days, t),
      });
    }
    return t("settings.syncCronDescLeadMonthly", { days: formatNumbersCompact(date.days, t) });
  }

  const days = formatNumbersCompact(date.days, t);
  const weekday = weekdayPhrase(date.weekdays, t);
  if (date.months) {
    return t("settings.syncCronDescLeadDayOrWeekdayInMonths", {
      months: formatMonths(date.months, t),
      days,
      weekday,
    });
  }
  return t("settings.syncCronDescLeadDayOrWeekday", { days, weekday });
}

function formatHourWindows(
  hours: number[],
  minuteMin: number,
  minuteMax: number,
  t: CronDescribeTranslate,
): string {
  const groups: number[][] = [];
  let current: number[] = [];
  for (const hour of hours) {
    if (!current.length || hour === current[current.length - 1] + 1) {
      current.push(hour);
    } else {
      groups.push(current);
      current = [hour];
    }
  }
  if (current.length) groups.push(current);
  return groups
    .map(group => t("settings.syncCronDescTimeRange", {
      start: clockTime(group[0], minuteMin),
      end: clockTime(group[group.length - 1], minuteMax),
    }))
    .join(listSeparator(t));
}

function renderTime(time: TimeResult, t: CronDescribeTranslate): string {
  if (time.kind === "every-minute") return t("settings.syncCronDescEveryMinute");

  if (time.kind === "every-n-minutes") {
    const n = time.n ?? 1;
    return n <= 1
      ? t("settings.syncCronDescEveryMinute")
      : t("settings.syncCronDescEveryMinutes", { n });
  }

  if (time.kind === "hourly") {
    const minutes = time.minutes ?? [];
    if (minutes.length === 1 && minutes[0] === 0) return t("settings.syncCronDescEveryHour");
    if (minutes.length === 1) {
      return t("settings.syncCronDescHourlyAtMinute", { minute: minutes[0] });
    }
    return t("settings.syncCronDescHourlyAtMinutes", {
      minutes: formatNumbersCompact(minutes, t),
    });
  }

  if (time.kind === "every-n-hours") {
    const n = time.n ?? 1;
    const minutes = time.minutes ?? [];
    if (minutes.length === 1 && minutes[0] === 0) {
      return t("settings.syncCronDescEveryNHours", { n });
    }
    if (minutes.length === 1) {
      return t("settings.syncCronDescEveryNHoursAtMinute", { n, minute: minutes[0] });
    }
    return t("settings.syncCronDescEveryNHoursAtMinutes", {
      n,
      minutes: formatNumbersCompact(minutes, t),
    });
  }

  if (time.kind === "hourly-range") {
    return t("settings.syncCronDescHourlyRange", {
      start: clockTime(time.startHour ?? 0, time.minute ?? 0),
      end: clockTime(time.endHour ?? 0, time.minute ?? 0),
    });
  }

  if (time.kind === "minute-over-hours") {
    const hours = formatHourWindows(
      time.hours ?? [],
      time.minuteMin ?? 0,
      time.minuteMax ?? 59,
      t,
    );
    const n = time.n ?? 1;
    if (n <= 1) return t("settings.syncCronDescEveryMinuteOverHours", { hours });
    return t("settings.syncCronDescMinuteOverHours", { n, hours });
  }

  return (time.times ?? []).join(listSeparator(t));
}

function fallbackField(field: string, index: number, t: CronDescribeTranslate): string {
  const maxByIndex = [59, 23, 31, 12, 7];
  const items = parseField(field);
  return items.map((item) => {
    if (item.type === "star") {
      if (item.step === undefined) return t("settings.syncCronDescAny");
      return t("settings.syncCronDescStepEvery", { n: item.step });
    }
    if (item.type === "range") {
      const range = t("settings.syncCronDescRange", { start: item.start, end: item.end });
      if (item.step !== undefined) {
        return t("settings.syncCronDescRangeEvery", { range, n: item.step });
      }
      return range;
    }
    if (index === 4) return t(`settings.syncCronDescWd${item.value === 7 ? 0 : item.value}`);
    if (item.step !== undefined) {
      const range = t("settings.syncCronDescRange", {
        start: item.value,
        end: maxByIndex[index] ?? item.value,
      });
      return t("settings.syncCronDescRangeEvery", { range, n: item.step });
    }
    return String(item.value);
  }).join(listSeparator(t));
}

function fallbackDescription(fields: readonly string[], t: CronDescribeTranslate): string {
  const labelKeys = [
    "SegMinute",
    "SegHour",
    "SegDay",
    "SegMonth",
    "SegWeekday",
  ] as const;
  const separators = t("settings.syncCronDescSegSep");
  const segments = labelKeys.map((labelKey, index) => t("settings.syncCronDescSeg", {
    label: t(`settings.syncCronDesc${labelKey}`),
    value: fallbackField(String(fields[index] ?? "*").trim(), index, t),
  }));
  return t("settings.syncCronDescFallback", { segments: segments.join(separators) });
}

function capitalizeFirst(value: string): string {
  return value.replace(/^[a-z]/, char => char.toUpperCase());
}

export function describeCron(fields: readonly string[], t: CronDescribeTranslate): string | null {
  if (!cronFieldsValid(fields)) return null;

  const minuteRaw = String(fields[0] ?? "").trim();
  const hourRaw = String(fields[1] ?? "").trim();
  const dayRaw = String(fields[2] ?? "").trim();
  const monthRaw = String(fields[3] ?? "").trim();
  const weekRaw = String(fields[4] ?? "").trim();

  const minuteItems = parseField(minuteRaw);
  const hourItems = parseField(hourRaw);
  const dayItems = parseField(dayRaw);
  const monthItems = parseField(monthRaw);
  const weekItems = parseField(weekRaw);

  const M = expandField(minuteItems, 0, 59);
  const H = expandField(hourItems, 0, 23);
  const dayValues = expandField(dayItems, 1, 31);
  const monthValues = expandField(monthItems, 1, 12);
  const weekValues = weekdayValues(weekItems);

  const date = classifyDate(dayRaw, weekRaw, dayValues, weekValues, monthValues);
  const time = classifyTime(minuteItems, hourItems, M, H);

  if (!time) return fallbackDescription(fields, t);

  if (time.kind === "times") {
    const lead = dateLead(date, t);
    const times = (time.times ?? []).join(listSeparator(t));
    return t("settings.syncCronDescJoinTime", { lead, time: times });
  }

  const phrase = renderTime(time, t);
  const omitLead = date.kind === "every-day"
    && date.months === null
    && time.kind !== "hourly-range"
    && time.kind !== "minute-over-hours";
  if (omitLead) return capitalizeFirst(phrase);

  const lead = dateLead(date, t);
  return t("settings.syncCronDescJoinRecurring", { lead, time: phrase });
}
