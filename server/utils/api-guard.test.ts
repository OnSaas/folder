import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isOpenApiPath,
  isRetiredPublicPath,
  shouldProtectApi,
  sessionFingerprintValid,
} from "./api-guard";

describe("api guard", () => {
  it("leaves login open and protects other api paths", () => {
    assert.equal(isOpenApiPath("/api/auth/login"), true);
    assert.equal(shouldProtectApi("/api/auth/login"), false);
    assert.equal(shouldProtectApi("/api/auth/logout"), true);
    assert.equal(shouldProtectApi("/api/bucket"), true);
    assert.equal(shouldProtectApi("/api/storages"), true);
    assert.equal(shouldProtectApi("/api/transfers"), true);
    assert.equal(shouldProtectApi("/api/transfers/run-1"), true);
    assert.equal(shouldProtectApi("/api/transfers/activity"), true);
    assert.equal(shouldProtectApi("/api/transfers/activity/evt-1"), true);
    assert.equal(shouldProtectApi("/api/mounts/b2/list"), true);
    assert.equal(shouldProtectApi("/preview/docs/a.png"), true);
    assert.equal(shouldProtectApi("/upload/root/complete/x/y/z"), true);
    assert.equal(shouldProtectApi("/dav"), false);
    assert.equal(shouldProtectApi("/dav/a"), false);
    assert.equal(shouldProtectApi("/webdav"), false);
  });

  it("matches the retired file links without matching unrelated paths", () => {
    assert.equal(isRetiredPublicPath("/public"), true);
    assert.equal(isRetiredPublicPath("/public/a.html"), true);
    assert.equal(isRetiredPublicPath("/publicity"), false);
  });

  it("leaves only the exact health path open", () => {
    assert.equal(isOpenApiPath("/api/health"), true);
    assert.equal(shouldProtectApi("/api/health"), false);
    assert.equal(shouldProtectApi("/api/health/"), true);
    assert.equal(shouldProtectApi("/api/health/details"), true);
    assert.equal(shouldProtectApi("/api/healthcheck"), true);
  });

  it("rejects missing or stale session fingerprints", () => {
    assert.equal(sessionFingerprintValid(undefined, "abc"), false);
    assert.equal(sessionFingerprintValid("abc", ""), false);
    assert.equal(sessionFingerprintValid("abc", "def"), false);
    assert.equal(sessionFingerprintValid("abc", "abc"), true);
  });
});
