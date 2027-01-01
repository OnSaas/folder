import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatVersion, nextFromTags, singaporeDateParts } from "./release-version.mjs";

describe("release-version", () => {
  const parts = singaporeDateParts(new Date("2027-01-01T00:00:00Z"));

  it("uses the Singapore date across midnight", () => {
    const before = singaporeDateParts(new Date("2026-12-31T15:59:59Z"));
    const after = singaporeDateParts(new Date("2026-12-31T16:00:00Z"));
    assert.equal(formatVersion(before, 2), "26.12.31.2");
    assert.equal(formatVersion(after, 2), "27.01.01.2");
  });

  it("increments the highest sequence even when there are gaps", () => {
    assert.equal(nextFromTags(parts, ["v27.01.01.3", "v27.01.01.1"]), "27.01.01.4");
  });

  it("starts at one when there are no tags", () => {
    assert.equal(nextFromTags(parts, []), "27.01.01.1");
  });

  it("ignores malformed tags and tags for other dates", () => {
    const tags = ["v27.01.02.99", "v27.01.01.08", "v27.01.01.9-extra", "27.01.01.9", "v27.01.01.0"];
    assert.equal(nextFromTags(parts, tags), "27.01.01.1");
  });
});
