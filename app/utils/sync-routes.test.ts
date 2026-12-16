import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SYNC_PAGE, legacySyncLocation, syncRedirectTarget } from "../../shared/utils/sync-routes";

describe("legacy sync routes", () => {
  it("sends the transfer center to the sync page", () => {
    assert.equal(syncRedirectTarget("/transfers"), SYNC_PAGE);
    assert.equal(syncRedirectTarget("/transfers/"), SYNC_PAGE);
    assert.equal(legacySyncLocation("/transfers"), SYNC_PAGE);
    assert.equal(legacySyncLocation("/transfers/"), SYNC_PAGE);
  });

  it("sends the old settings task hash to the sync page", () => {
    assert.equal(legacySyncLocation("/settings", "#sync"), SYNC_PAGE);
    assert.equal(legacySyncLocation("/settings/", "sync"), SYNC_PAGE);
  });

  it("leaves the current sync page, settings sections, and APIs alone", () => {
    assert.equal(syncRedirectTarget("/sync"), null);
    assert.equal(syncRedirectTarget("/api/transfers"), null);
    assert.equal(syncRedirectTarget("/transfers/extra"), null);
    assert.equal(legacySyncLocation("/sync", ""), null);
    assert.equal(legacySyncLocation("/settings", ""), null);
    assert.equal(legacySyncLocation("/settings", "#backup"), null);
    assert.equal(legacySyncLocation("/settings", "#sync-defaults"), null);
    assert.equal(legacySyncLocation("/settings", "#general"), null);
    assert.equal(legacySyncLocation("/settings", "#storage"), null);
  });
});
