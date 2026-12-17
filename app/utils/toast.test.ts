import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TOAST_DURATION_MS, toastA11y, toastIcon, toastIconClass } from "./toast";

describe("toast duration", () => {
  it("uses ten seconds for every toast", () => {
    assert.equal(TOAST_DURATION_MS, 10_000);
  });
});

describe("toast presentation", () => {
  it("maps colors to icons", () => {
    assert.equal(toastIcon("success"), "lucide:check");
    assert.equal(toastIcon("error"), "lucide:alert-circle");
    assert.equal(toastIcon("warning"), "lucide:message-circle-warning");
    assert.equal(toastIcon("info"), "lucide:info");
    assert.equal(toastIcon("primary"), "lucide:info");
    assert.equal(toastIcon("neutral"), "lucide:info");
    assert.equal(toastIcon(undefined), "lucide:info");
  });

  it("maps colors to icon tones", () => {
    assert.equal(toastIconClass("success"), "text-success");
    assert.equal(toastIconClass("error"), "text-error");
    assert.equal(toastIconClass("warning"), "text-warning");
    assert.equal(toastIconClass("info"), "text-info");
    assert.equal(toastIconClass("primary"), "text-primary");
    assert.equal(toastIconClass("neutral"), "text-muted");
  });

  it("uses assertive alerts only for errors", () => {
    assert.deepEqual(toastA11y("error"), { role: "alert", live: "assertive" });
    assert.deepEqual(toastA11y("success"), { role: "status", live: "polite" });
    assert.deepEqual(toastA11y(undefined), { role: "status", live: "polite" });
  });
});
