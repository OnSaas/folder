import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TOAST_DURATION_MS } from "./toast";

describe("toast duration", () => {
  it("uses ten seconds for every toast", () => {
    assert.equal(TOAST_DURATION_MS, 10_000);
  });
});
