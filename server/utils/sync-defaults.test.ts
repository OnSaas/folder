import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { keys } from "../storage/keys";
import {
  FALLBACK_SYNC_DEFAULTS,
  chooseStoredSyncDefaults,
  parseSyncDefaults,
  resolveSyncDefaults,
} from "./sync-defaults";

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

const other = { ...valid, mode: "incremental", conflict: "newer" };

describe("sync defaults", () => {
  it("returns the factory policy when nothing is stored", () => {
    assert.deepEqual(resolveSyncDefaults(null), FALLBACK_SYNC_DEFAULTS);
    assert.equal(parseSyncDefaults(null), null);
    assert.equal(parseSyncDefaults("nope"), null);
  });

  it("accepts a policy and clamps the interval", () => {
    const parsed = parseSyncDefaults({ ...valid, everyMinutes: 0 });
    assert.equal(parsed?.everyMinutes, 1);
    assert.equal(parseSyncDefaults({ ...valid, everyMinutes: 999999 })?.everyMinutes, 10080);
    assert.equal(parseSyncDefaults(valid)?.mode, "full");
    assert.equal(parseSyncDefaults({ ...valid, excludes: "" })?.excludes, "");
  });

  it("rejects task modes and broken cron that jobs cannot run", () => {
    assert.equal(parseSyncDefaults({ ...valid, mode: "transfer" }), null);
    assert.equal(parseSyncDefaults({ ...valid, scheduleKind: "cron", cronExpr: "0 3 *" }), null);
    assert.equal(parseSyncDefaults({ ...valid, deletePolicy: "purge" }), null);
  });

  it("keeps a stored policy and falls back when the record is corrupt", () => {
    assert.equal(resolveSyncDefaults(valid).conflict, "skip");
    assert.equal(resolveSyncDefaults({ mode: "transfer" }).mode, "incremental");
  });

  it("keeps the legacy KV key and writes a separate key", () => {
    assert.equal(keys.backupDefaults(), "settings:backup-defaults");
    assert.equal(keys.syncDefaults(), "settings:sync-defaults");
    assert.notEqual(keys.backupDefaults(), keys.syncDefaults());
  });

  it("prefers the new record and migrates a valid legacy record", () => {
    const current = chooseStoredSyncDefaults(valid, other);
    assert.equal(current.value.mode, "full");
    assert.equal(current.migrate, null);

    const legacy = chooseStoredSyncDefaults(null, valid);
    assert.equal(legacy.value.conflict, "skip");
    assert.deepEqual(legacy.migrate, legacy.value);

    const corruptNew = chooseStoredSyncDefaults({ mode: "transfer" }, valid);
    assert.equal(corruptNew.value.mode, "full");
    assert.equal(corruptNew.migrate?.mode, "full");

    const empty = chooseStoredSyncDefaults("nope", { mode: "transfer" });
    assert.equal(empty.value.mode, "incremental");
    assert.equal(empty.migrate, null);
  });
});
