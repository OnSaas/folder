import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describeCron } from "./cron-describe";

type Messages = Record<string, unknown>;

function loadMessages(locale: "zh-CN" | "en"): Messages {
  return JSON.parse(readFileSync(new URL(`../../i18n/locales/${locale}.json`, import.meta.url), "utf8"));
}

function createTranslate(locale: "zh-CN" | "en") {
  const messages = loadMessages(locale);
  return (key: string, params?: Record<string, unknown> | number): string => {
    const value = key.split(".").reduce<unknown>((current, part) => {
      if (current && typeof current === "object") return (current as Record<string, unknown>)[part];
      return undefined;
    }, messages);
    assert.equal(typeof value, "string", `missing i18n key ${key} in ${locale}`);
    if (params === undefined || typeof params === "number") return value as string;
    return (value as string).replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));
  };
}

const tZh = createTranslate("zh-CN");
const tEn = createTranslate("en");

function desc(expr: string, t = tZh): string | null {
  return describeCron(expr.split(" "), t);
}

describe("describeCron common schedules (zh)", () => {
  it("describes daily times with padded hours", () => {
    assert.equal(desc("0 3 * * *"), "每天 03:00");
  });

  it("describes weekdays, Sundays via 0 and 7, and weekends", () => {
    assert.equal(desc("0 5 * * 5"), "每周五 05:00");
    assert.equal(desc("0 5 * * 0"), "每周日 05:00");
    assert.equal(desc("0 5 * * 7"), "每周日 05:00");
    assert.equal(desc("0 10 * * 0,6"), "周末 10:00");
    assert.equal(desc("0 10 * * 6,0"), "周末 10:00");
    assert.equal(desc("0 10 * * 6-7"), "周末 10:00");
    assert.equal(desc("0 10 * * 0,7"), "每周日 10:00");
    assert.equal(desc("0 9 * * 1-5"), "工作日 09:00");
    assert.equal(desc("0 5 * * 1,3,5"), "每周一、三、五 05:00");
  });

  it("describes monthly and yearly dates", () => {
    assert.equal(desc("0 0 1 * *"), "每月 1 日 00:00");
    assert.equal(desc("0 0 1,15 * *"), "每月 1、15 日 00:00");
    assert.equal(desc("0 0 1 1 *"), "每年 1 月 1 日 00:00");
    assert.equal(desc("0 0 1 1,7 *"), "每年 1 月 1 日、7 月 1 日 00:00");
  });

  it("describes minute and hour recurrences", () => {
    assert.equal(desc("*/30 * * * *"), "每 30 分钟");
    assert.equal(desc("*/1 * * * *"), "每分钟");
    assert.equal(desc("* * * * *"), "每分钟");
    assert.equal(desc("0 * * * *"), "每小时");
    assert.equal(desc("30 * * * *"), "每小时 30 分");
    assert.equal(desc("0,30 * * * *"), "每小时 0、30 分");
    assert.equal(desc("0 */2 * * *"), "每 2 小时");
    assert.equal(desc("30 */2 * * *"), "每 2 小时的第 30 分");
  });

  it("describes enumerated times, hour ranges and minute steps", () => {
    assert.equal(desc("0 9,18 * * *"), "每天 09:00、18:00");
    assert.equal(desc("0,30 9 * * *"), "每天 09:00、09:30");
    assert.equal(desc("0 9-17 * * *"), "每天 09:00-17:00 每小时");
    assert.equal(desc("*/15 9-17 * * *"), "每天 09:00-17:45 每 15 分钟");
    assert.equal(desc("* 9 * * *"), "每天 09:00-09:59 每分钟");
  });

  it("keeps day-of-month and weekday OR semantics readable", () => {
    assert.equal(desc("0 5 1 * 5"), "每月 1 日或每周五 05:00");
  });

  it("describes weekday schedules within months", () => {
    assert.equal(desc("0 9 * 1 1-5"), "每年 1 月的工作日 09:00");
    assert.equal(desc("0 10 * 1 0,6"), "每年 1 月的周末 10:00");
  });

  it("falls back to readable segments for complex valid expressions", () => {
    const complicated = desc("0,15,30,45 9-17 * * *");
    assert.ok(complicated);
    assert.ok(complicated.startsWith("自定义定时："));
    assert.match(complicated, /分钟/);
    assert.ok(!complicated.includes("0,15,30,45 9-17 * * *"));

    const nested = desc("*/15 */2 * * *");
    assert.ok(nested);
    assert.ok(nested.length > 0);
    assert.ok(nested.startsWith("自定义定时："));
  });

  it("returns null for invalid fields instead of a misleading schedule", () => {
    assert.equal(describeCron(["0", "24", "*", "*", "*"], tZh), null);
    assert.equal(describeCron(["60", "3", "*", "*", "*"], tZh), null);
    assert.equal(describeCron(["0", "3", "*", "*", "abc"], tZh), null);
    assert.equal(describeCron(["", "3", "*", "*", "*"], tZh), null);
    assert.equal(describeCron([], tZh), null);
  });
});

describe("describeCron English output", () => {
  it("describes daily, weekly, monthly and yearly schedules", () => {
    assert.equal(desc("0 3 * * *", tEn), "Every day at 03:00");
    assert.equal(desc("0 5 * * 5", tEn), "Every Fri at 05:00");
    assert.equal(desc("0 5 * * 0", tEn), "Every Sun at 05:00");
    assert.equal(desc("0 5 * * 7", tEn), "Every Sun at 05:00");
    assert.equal(desc("0 5 * * 1,3,5", tEn), "Every Mon, Wed, Fri at 05:00");
    assert.equal(desc("0 0 1 * *", tEn), "Monthly on day 1 at 00:00");
    assert.equal(desc("0 0 1 1 *", tEn), "Every year on Jan 1 at 00:00");
    assert.equal(desc("0 0 1 1,7 *", tEn), "Every year on Jan 1, Jul 1 at 00:00");
  });

  it("describes weekdays, weekends and OR semantics", () => {
    assert.equal(desc("0 9 * * 1-5", tEn), "Weekdays at 09:00");
    assert.equal(desc("0 10 * * 0,6", tEn), "Weekends at 10:00");
    assert.equal(desc("0 5 1 * 5", tEn), "Monthly on day 1 or every Fri at 05:00");
  });

  it("describes recurrences and combinations", () => {
    assert.equal(desc("*/30 * * * *", tEn), "Every 30 minutes");
    assert.equal(desc("*/1 * * * *", tEn), "Every minute");
    assert.equal(desc("* * * * *", tEn), "Every minute");
    assert.equal(desc("0 * * * *", tEn), "Every hour");
    assert.equal(desc("30 * * * *", tEn), "Every hour at minute 30");
    assert.equal(desc("0 */2 * * *", tEn), "Every 2 hours");
    assert.equal(desc("0 9,18 * * *", tEn), "Every day at 09:00, 18:00");
    assert.equal(desc("0,30 9 * * *", tEn), "Every day at 09:00, 09:30");
    assert.equal(desc("0 9-17 * * *", tEn), "Every day, every hour from 09:00 to 17:00");
    assert.equal(desc("*/15 9-17 * * *", tEn), "Every day, every 15 minutes during 09:00-17:45");
  });

  it("returns null for invalid input in English too", () => {
    assert.equal(describeCron(["0", "3", "*", "*", "abc"], tEn), null);
  });

  it("uses readable fallback text for complex expressions", () => {
    const text = desc("*/15 */2 * * *", tEn);
    assert.ok(text);
    assert.ok(text.startsWith("Custom schedule: "));
    assert.match(text, /minutes/);
  });
});

describe("describeCron i18n keys", () => {
  it("keeps syncCronDesc keys aligned between zh-CN and en", () => {
    const zhSettings = loadMessages("zh-CN").settings as Record<string, unknown>;
    const enSettings = loadMessages("en").settings as Record<string, unknown>;
    const descKeys = (settings: Record<string, unknown>) =>
      Object.keys(settings).filter(key => key.startsWith("syncCronDesc")).sort();
    assert.deepEqual(descKeys(zhSettings), descKeys(enSettings));
    assert.ok(descKeys(zhSettings).length > 0);
  });

  it("does not end user-facing description strings with a period", () => {
    for (const locale of ["zh-CN", "en"] as const) {
      const settings = loadMessages(locale).settings as Record<string, unknown>;
      for (const [key, value] of Object.entries(settings)) {
        if (!key.startsWith("syncCronDesc") || typeof value !== "string") continue;
        assert.ok(!/[.。]$/.test(value), `${locale} settings.${key} ends with a period`);
      }
    }
  });
});
