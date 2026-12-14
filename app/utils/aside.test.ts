import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ASIDE_CLOSED,
  ASIDE_OPEN,
  defaultAsideOpen,
  parseAsidePreference,
  resolveAsideOpen,
} from "./aside";

describe("aside preferences", () => {
  it("parses the persisted values", () => {
    assert.equal(parseAsidePreference(ASIDE_OPEN), true);
    assert.equal(parseAsidePreference(ASIDE_CLOSED), false);
  });

  it("treats missing and malformed values as absent", () => {
    for (const raw of [null, undefined, "", "true", "false", "Closed", "{}"]) {
      assert.equal(parseAsidePreference(raw), null);
    }
  });

  it("defaults to open on desktop and closed on mobile", () => {
    assert.equal(defaultAsideOpen(true), true);
    assert.equal(defaultAsideOpen(false), false);
  });

  it("uses the stored preference over the viewport default", () => {
    assert.equal(resolveAsideOpen(ASIDE_OPEN, false), true);
    assert.equal(resolveAsideOpen(ASIDE_CLOSED, true), false);
  });

  it("falls back to the viewport default when the stored value is invalid", () => {
    assert.equal(resolveAsideOpen("garbage", true), true);
    assert.equal(resolveAsideOpen("garbage", false), false);
    assert.equal(resolveAsideOpen(null, true), true);
    assert.equal(resolveAsideOpen(null, false), false);
  });
});
