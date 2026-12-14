import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  FALLBACK_BACKUP_DEFAULTS,
  parseBackupDefaults,
  resolveBackupDefaults,
} from "./backup-defaults";

const valid = {
  mode: "full",
  deletePolicy: "trash",
  conflict: "skip",
  excludes: "*.tmp",
  scheduleKind: "interval",
  everyMinutes: 15,
  cronExpr: "0 3 * * *",
  tz: "Asia/Shanghai",
};

describe("backup defaults", () => {
  it("returns the factory policy when nothing is stored", () => {
    assert.deepEqual(resolveBackupDefaults(null), FALLBACK_BACKUP_DEFAULTS);
    assert.equal(parseBackupDefaults(null), null);
    assert.equal(parseBackupDefaults("nope"), null);
  });

  it("accepts a policy and clamps the interval", () => {
    const parsed = parseBackupDefaults({ ...valid, everyMinutes: 0 });
    assert.equal(parsed?.everyMinutes, 1);
    assert.equal(parseBackupDefaults({ ...valid, everyMinutes: 999999 })?.everyMinutes, 10080);
    assert.equal(parseBackupDefaults(valid)?.mode, "full");
    assert.equal(parseBackupDefaults({ ...valid, excludes: "" })?.excludes, "");
  });

  it("rejects task modes and broken cron that jobs cannot run", () => {
    assert.equal(parseBackupDefaults({ ...valid, mode: "transfer" }), null);
    assert.equal(parseBackupDefaults({ ...valid, scheduleKind: "cron", cronExpr: "0 3 *" }), null);
    assert.equal(parseBackupDefaults({ ...valid, deletePolicy: "purge" }), null);
  });

  it("keeps a stored policy and falls back when the record is corrupt", () => {
    assert.equal(resolveBackupDefaults(valid).conflict, "skip");
    assert.equal(resolveBackupDefaults({ mode: "transfer" }).mode, "incremental");
  });
});
