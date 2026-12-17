import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CRON_FIELD_RANGES,
  cronFieldIssue,
  cronFieldsValid,
  joinCron,
  splitCron,
} from "./cron-fields";

describe("splitCron", () => {
  it("splits a full expression into five fields", () => {
    assert.deepEqual(splitCron("0 5 * * 3"), ["0", "5", "*", "*", "3"]);
  });

  it("pads missing fields and drops extras", () => {
    assert.deepEqual(splitCron("0 5"), ["0", "5", "*", "*", "*"]);
    assert.deepEqual(splitCron("0 5 * * 3 9"), ["0", "5", "*", "*", "3"]);
  });

  it("falls back to wildcards for empty input", () => {
    assert.deepEqual(splitCron(""), ["*", "*", "*", "*", "*"]);
    assert.deepEqual(splitCron(undefined), ["*", "*", "*", "*", "*"]);
    assert.deepEqual(splitCron("   "), ["*", "*", "*", "*", "*"]);
  });
});

describe("joinCron", () => {
  it("joins fields back into a five-part expression", () => {
    assert.equal(joinCron(["0", "5", "*", "*", "3"]), "0 5 * * 3");
    assert.equal(joinCron([" 0 ", "5", "*", "*", "3 "]), "0 5 * * 3");
  });

  it("round trips a split expression", () => {
    assert.equal(joinCron(splitCron("0 5 * * 3")), "0 5 * * 3");
  });
});

describe("cronFieldIssue", () => {
  it("accepts the supported syntax", () => {
    for (const field of ["*", "0", "59", "*/30", "0-30/10", "1-5", "1,15", "0,30-45,*/10"]) {
      assert.equal(cronFieldIssue(field, 0), null, field);
    }
    assert.equal(cronFieldIssue("23", 1), null);
    assert.equal(cronFieldIssue("1", 2), null);
    assert.equal(cronFieldIssue("12", 3), null);
    assert.equal(cronFieldIssue("0", 4), null);
    assert.equal(cronFieldIssue("7", 4), null);
  });

  it("rejects out-of-range values", () => {
    assert.equal(cronFieldIssue("60", 0), "range");
    assert.equal(cronFieldIssue("24", 1), "range");
    assert.equal(cronFieldIssue("0", 2), "range");
    assert.equal(cronFieldIssue("32", 2), "range");
    assert.equal(cronFieldIssue("13", 3), "range");
    assert.equal(cronFieldIssue("8", 4), "range");
    assert.equal(cronFieldIssue("50-60", 0), "range");
  });

  it("rejects empty, letters and malformed values", () => {
    assert.equal(cronFieldIssue("", 0), "empty");
    assert.equal(cronFieldIssue("   ", 0), "empty");
    assert.equal(cronFieldIssue("abc", 0), "syntax");
    assert.equal(cronFieldIssue("JAN", 3), "syntax");
    assert.equal(cronFieldIssue("1,,2", 0), "syntax");
    assert.equal(cronFieldIssue("1-2-3", 0), "syntax");
    assert.equal(cronFieldIssue("5-", 0), "syntax");
  });

  it("rejects reversed ranges and non-positive steps", () => {
    assert.equal(cronFieldIssue("5-3", 0), "order");
    assert.equal(cronFieldIssue("*/0", 0), "step");
    assert.equal(cronFieldIssue("1-5/0", 0), "step");
  });

  it("rejects unknown field indexes", () => {
    assert.equal(cronFieldIssue("1", 5), "syntax");
  });
});

describe("cronFieldsValid", () => {
  it("accepts a valid five-field set", () => {
    assert.equal(cronFieldsValid(["0", "5", "*", "*", "3"]), true);
    assert.equal(cronFieldsValid(["*/30", "0-23/2", "1,15", "1-12", "0-7"]), true);
  });

  it("rejects sets containing an invalid field", () => {
    assert.equal(cronFieldsValid(["0", "5", "*", "*", "8"]), false);
    assert.equal(cronFieldsValid(["0", "", "*", "*", "3"]), false);
    assert.equal(cronFieldsValid(["0", "5", "*", "*"]), false);
  });

  it("exposes the per-field ranges", () => {
    assert.deepEqual(CRON_FIELD_RANGES.map(range => [range.min, range.max]), [
      [0, 59],
      [0, 23],
      [1, 31],
      [1, 12],
      [0, 7],
    ]);
  });
});
