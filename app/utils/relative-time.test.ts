import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyWhen, formatRelative } from "./relative-time";

const now = Date.parse("2026-06-15T12:00:00.000Z");

describe("classifyWhen", () => {
  it("treats empty and invalid values as empty", () => {
    assert.deepEqual(classifyWhen(null, now), { kind: "empty" });
    assert.deepEqual(classifyWhen("", now), { kind: "empty" });
    assert.deepEqual(classifyWhen("nope", now), { kind: "empty" });
  });

  it("uses a short relative label inside a week and a date after that", () => {
    assert.equal(classifyWhen(now - 10_000, now).kind, "now");
    assert.deepEqual(classifyWhen(now - 5 * 60_000, now), {
      kind: "relative", unit: "minute", value: 5, future: false,
    });
    assert.deepEqual(classifyWhen(now - 3 * 60 * 60_000, now), {
      kind: "relative", unit: "hour", value: 3, future: false,
    });
    assert.deepEqual(classifyWhen(now - 2 * 24 * 60 * 60_000, now), {
      kind: "relative", unit: "day", value: 2, future: false,
    });
    assert.deepEqual(classifyWhen(now + 2 * 60 * 60_000, now), {
      kind: "relative", unit: "hour", value: 2, future: true,
    });
    const old = classifyWhen(now - 10 * 24 * 60 * 60_000, now);
    assert.equal(old.kind, "date");
    assert.equal(classifyWhen(0, now).kind, "date");
  });
});


it("can keep older activity relative through the locale's days-ago message", () => {
  const older = now - 10 * 24 * 60 * 60_000;
  const translate = (key: string, params?: Record<string, unknown> | number) => {
    assert.equal(key, "time.daysAgo");
    assert.deepEqual(params, { n: 10 });
    return "10 天前";
  };
  assert.equal(formatRelative(older, translate, "zh-CN", now, { alwaysRelative: true }), "10 天前");
});
