import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatUsagePercent, usageRatio } from "./usage";

const GB = 1_000_000_000;

describe("usage percent formatting", () => {
  it("rounds to whole percentages and clamps at 100%", () => {
    assert.equal(formatUsagePercent(1.16 * GB, 10 * GB), "12%");
    assert.equal(formatUsagePercent(10 * GB, 10 * GB), "100%");
    assert.equal(formatUsagePercent(12 * GB, 10 * GB), "100%");
  });

  it("rounds half and fractional values", () => {
    assert.equal(formatUsagePercent(1.4 * GB, 10 * GB), "14%");
    assert.equal(formatUsagePercent(1.5 * GB, 10 * GB), "15%");
  });

  it("avoids showing 0% when some bytes are used", () => {
    assert.equal(formatUsagePercent(1, 10 * GB), "<1%");
    assert.equal(formatUsagePercent(0.9 * GB, 10 * GB), "9%");
    assert.equal(formatUsagePercent(0.01 * GB, 10 * GB), "<1%");
  });

  it("shows 0% when nothing is used", () => {
    assert.equal(formatUsagePercent(0, 10 * GB), "0%");
  });

  it("handles invalid limits and values", () => {
    assert.equal(formatUsagePercent(5 * GB, 0), "0%");
    assert.equal(formatUsagePercent(5 * GB, -1), "0%");
    assert.equal(formatUsagePercent(Number.NaN, 10 * GB), "0%");
    assert.equal(formatUsagePercent(-1, 10 * GB), "0%");
  });
});

describe("usageRatio", () => {
  it("calculates fractional fill and clamps both ends", () => {
    assert.equal(usageRatio(1, 8), 12.5);
    assert.equal(usageRatio(0, 8), 0);
    assert.equal(usageRatio(-1, 8), 0);
    assert.equal(usageRatio(10, 8), 100);
  });

  it("returns null for unavailable usage or invalid capacity", () => {
    for (const total of [undefined, null, 0, -1, Infinity, NaN]) {
      assert.equal(usageRatio(1, total), null);
    }
    assert.equal(usageRatio(undefined, 8), null);
    assert.equal(usageRatio(NaN, 8), null);
  });
});
