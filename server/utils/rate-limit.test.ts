import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MemoryFolderBucket } from "../sync/r2-memory";
import {
  AUTH_MAX_FAILURES,
  AUTH_WINDOW_MS,
  assertNotRateLimited,
  authFailKey,
  clearAuthFailures,
  clientIp,
  evaluateFailure,
  getAuthFailureState,
  recordAuthFailure,
} from "./rate-limit";

describe("rate limit", () => {
  let bucket: MemoryFolderBucket;
  const globals = globalThis as typeof globalThis & { __env__?: { BLOB: MemoryFolderBucket } };
  beforeEach(() => {
    bucket = new MemoryFolderBucket();
    globals.__env__ = { BLOB: bucket };
  });
  afterEach(() => { delete globals.__env__; });

  it("is not limited at the start of a window", () => {
    assert.equal(evaluateFailure(null, 1000).limited, false);
  });

  it("atomically counts concurrent failures and caps later updates", async (t) => {
    const now = Date.now();
    await Promise.all(Array.from({ length: 5 }, () => recordAuthFailure("web", "1.1.1.1", now)));
    const state = await getAuthFailureState("web", "1.1.1.1", now);
    assert.equal(state.count, AUTH_MAX_FAILURES);
    assert.equal(state.limited, true);
    const put = t.mock.method(bucket, "put");
    assert.equal((await recordAuthFailure("web", "1.1.1.1", now)).limited, true);
    assert.equal(put.mock.callCount(), 0);
  });

  it("resets an expired fixed window", async () => {
    for (let i = 0; i < AUTH_MAX_FAILURES; i++) await recordAuthFailure("web", "2.2.2.2", 0);
    const now = AUTH_WINDOW_MS + 1;
    assert.equal((await getAuthFailureState("web", "2.2.2.2", now)).limited, false);
    assert.equal((await recordAuthFailure("web", "2.2.2.2", now)).count, 1);
  });

  it("clears failures on success", async () => {
    await recordAuthFailure("web", "3.3.3.3");
    await clearAuthFailures("web", "3.3.3.3");
    assert.equal((await assertNotRateLimited("web", "3.3.3.3")).count, 0);
  });

  it("isolates web and dav scopes", async () => {
    for (let i = 0; i < AUTH_MAX_FAILURES; i++) await recordAuthFailure("dav", "9.9.9.9");
    assert.equal((await assertNotRateLimited("dav", "9.9.9.9")).limited, true);
    assert.equal((await assertNotRateLimited("web", "9.9.9.9")).limited, false);
    assert.ok(await bucket.head(authFailKey("dav", "9.9.9.9")));
    assert.equal(await bucket.head(authFailKey("web", "9.9.9.9")), null);
  });

  it("fails closed when the limiter store is unavailable", async (t) => {
    t.mock.method(bucket, "get", async () => { throw new Error("unavailable"); });
    assert.equal((await assertNotRateLimited("web", "4.4.4.4")).limited, true);
    assert.equal((await recordAuthFailure("web", "4.4.4.4")).limited, true);
  });

  it("prefers cf-connecting-ip over spoofed x-forwarded-for", () => {
    const headers = new Headers();
    headers.set("cf-connecting-ip", "203.0.113.9");
    headers.set("x-forwarded-for", "198.51.100.1");
    assert.equal(clientIp({ headers }), "203.0.113.9");
  });
});
