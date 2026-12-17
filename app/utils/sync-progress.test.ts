import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncProgress } from "./sync-progress";

describe("syncProgress", () => {
  it("starts at 0% with an empty track and totals", () => {
    const model = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { scanned: 5, copied: 0, failed: 0, skipped: 0, bytes: 0, totalFiles: 5, totalBytes: 4000 },
    });
    assert.equal(model.indeterminate, false);
    assert.equal(model.percent, 0);
    assert.equal(model.copied, 0);
    assert.equal(model.bytes, 0);
    assert.equal(model.totalFiles, 5);
    assert.equal(model.totalBytes, 4000);
    assert.equal(model.state, "running");
  });

  it("uses byte ratio first and rounds to an integer", () => {
    const model = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { scanned: 10, copied: 1, bytes: 370, totalFiles: 10, totalBytes: 1000 },
    });
    assert.equal(model.percent, 37);
    assert.equal(model.indeterminate, false);
  });

  it("reaches half progress by bytes even when file counts differ", () => {
    const model = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { copied: 2, bytes: 500, totalFiles: 10, totalBytes: 1000 },
    });
    assert.equal(model.percent, 50);
  });

  it("falls back to file count when total bytes are zero or absent", () => {
    const zeroBytes = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { copied: 3, bytes: 123, scanned: 10, totalFiles: 10, totalBytes: 0 },
    });
    assert.equal(zeroBytes.percent, 30);
    assert.equal(zeroBytes.totalBytes, null);

    const missingBytes = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { copied: 1, bytes: 123, scanned: 4 },
    });
    assert.equal(missingBytes.percent, 25);
    assert.equal(missingBytes.totalFiles, 4);
  });

  it("does not invent a percentage when totals are unknown", () => {
    const model = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { copied: 2, bytes: 100, scanned: 0 },
    });
    assert.equal(model.indeterminate, true);
    assert.equal(model.percent, null);
    assert.equal(model.totalFiles, null);
    assert.equal(model.totalBytes, null);
    assert.equal(model.state, "running");
  });

  it("shows queued and scanning as indeterminate with discovered count", () => {
    const queued = syncProgress({ status: "queued", phase: "scan", stats: { scanned: 0 } });
    assert.equal(queued.state, "queued");
    assert.equal(queued.indeterminate, true);
    assert.equal(queued.percent, null);

    const scanning = syncProgress({ status: "running", phase: "scan", stats: { scanned: 7 } });
    assert.equal(scanning.state, "scanning");
    assert.equal(scanning.indeterminate, true);
    assert.equal(scanning.percent, null);
    assert.equal(scanning.discovered, 7);
  });

  it("shows completed runs as full", () => {
    const model = syncProgress({
      status: "success",
      phase: "done",
      stats: { copied: 10, bytes: 1000, scanned: 10, totalFiles: 10, totalBytes: 1000 },
    });
    assert.equal(model.percent, 100);
    assert.equal(model.indeterminate, false);
    assert.equal(model.state, "done");
    assert.equal(model.totalFiles, 10);
    assert.equal(model.totalBytes, 1000);
  });

  it("clamps over-limit values at 100%", () => {
    const overBytes = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { copied: 12, bytes: 2000, totalFiles: 10, totalBytes: 1000 },
    });
    assert.equal(overBytes.percent, 100);

    const overFiles = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { copied: 12, bytes: 0, totalFiles: 10, totalBytes: 0 },
    });
    assert.equal(overFiles.percent, 100);
  });

  it("keeps the actual ratio and counts for failed and cancelled runs", () => {
    const failed = syncProgress({
      status: "failed",
      phase: "done",
      stats: { copied: 4, failed: 1, skipped: 2, bytes: 300, totalFiles: 10, totalBytes: 1000 },
    });
    assert.equal(failed.percent, 30);
    assert.equal(failed.state, "failed");
    assert.equal(failed.failed, 1);
    assert.equal(failed.skipped, 2);

    const cancelled = syncProgress({
      status: "cancelled",
      phase: "done",
      stats: { copied: 2, bytes: 250, totalFiles: 10, totalBytes: 1000 },
    });
    assert.equal(cancelled.percent, 25);
    assert.equal(cancelled.state, "cancelled");
  });

  it("ignores invalid values and treats paused as cancelled", () => {
    const invalid = syncProgress({
      status: "running",
      phase: "transfer",
      stats: { copied: Number.NaN, bytes: -5, totalFiles: 4, totalBytes: Number.POSITIVE_INFINITY },
    });
    assert.equal(invalid.percent, 0);
    assert.equal(invalid.totalBytes, null);
    assert.equal(invalid.state, "running");

    const paused = syncProgress({ status: "paused", phase: "done", stats: { copied: 1, totalFiles: 2, totalBytes: 0 } });
    assert.equal(paused.percent, 50);
    assert.equal(paused.state, "cancelled");
  });
});
