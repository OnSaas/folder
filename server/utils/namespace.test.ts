import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { MemoryKv } from "../storage/memory";
import { setKvOverride } from "../storage/kv";
import { toObjectPath, toDisplayPath } from "./namespace";
import { verifyBucket } from "./permission";
import { bucketRepository } from "../repositories/bucket";
import { userRepository } from "../repositories/user";

// Minimal Nitro stubs, same shape as the other handler tests.
const g = globalThis as any;
g.createError = (opts: any) => {
  const err: any = new Error(opts?.message || "error");
  err.statusCode = opts?.status;
  err.status = opts?.status;
  return err;
};
g.useEvent = () => ({ headers: new Headers(), path: "/" });
g.getCookie = () => undefined;
g.requireUserSession = async () => ({ user: { id: "owner" } });

describe("namespace path mapping", () => {
  it("maps display paths to internal object keys and back", () => {
    assert.equal(toObjectPath("files", ""), "files");
    assert.equal(toObjectPath("files", "docs/a.txt"), "files/docs/a.txt");
    assert.equal(toDisplayPath("files", "files"), "");
    assert.equal(toDisplayPath("files", "files/docs/a.txt"), "docs/a.txt");
    // round trip
    assert.equal(toDisplayPath("files", toObjectPath("files", "a/b/c.txt")), "a/b/c.txt");
  });
});

describe("verifyBucket without a namespace segment", () => {
  const kv = new MemoryKv();
  setKvOverride(kv);

  beforeEach(async () => {
    kv.store.clear();
    process.env.NUXT_BUCKET_NAME = "";
    delete process.env.NUXT_BUCKET_NAME;
  });

  it("resolves to the owner's default bucket when no bucket param exists", async () => {
    const now = Date.now();
    await userRepository.create({ id: "owner", name: "Owner", createdAt: now });
    await bucketRepository.create({
      id: "b-default",
      name: "files",
      userId: "owner",
      size: 0,
      count: 0,
      createdAt: now,
      updatedAt: now,
    });
    const event: any = { path: "/api/files/recent", headers: new Headers() };
    const { bucket, user } = await verifyBucket(event);
    assert.equal(bucket.name, "files");
    assert.equal(user.id, "owner");
  });

  it("rejects when the session user does not own the resolved bucket", async () => {
    const now = Date.now();
    await userRepository.create({ id: "owner", name: "Owner", createdAt: now });
    await bucketRepository.create({
      id: "b-default",
      name: "files",
      userId: "owner",
      size: 0,
      count: 0,
      createdAt: now,
      updatedAt: now,
    });
    g.requireUserSession = async () => ({ user: { id: "intruder" } });
    await assert.rejects(
      verifyBucket({ headers: new Headers() } as any),
      (err: any) => err?.statusCode === 401
    );
    g.requireUserSession = async () => ({ user: { id: "owner" } });
  });
});
