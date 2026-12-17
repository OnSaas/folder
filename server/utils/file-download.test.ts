import assert from "node:assert/strict";
import { before, test } from "node:test";
import { MemoryDriver, setDriverOverride } from "../storage/drivers";
import { MemoryKv } from "../storage/memory";
import { setKvOverride } from "../storage/kv";
import { bucketRepository } from "../repositories/bucket";
import { TEXT_PREVIEW_LIMIT } from "../../shared/utils/file-preview";

type TestEvent = {
  id: string;
  session: boolean;
  inline: boolean;
  method: string;
  range?: string;
  headers: Headers;
  status?: number;
};

const driver = new MemoryDriver();
const base = {
  name: "说明.txt", objectPath: "files/example.txt", bucketName: "files",
  type: "text", contentType: "text/plain", size: 12, storageId: "primary",
};
const records = {
  text: base,
  pdf: { ...base, name: "example.pdf", objectPath: "files/example.pdf", type: "pdf", contentType: "application/pdf" },
  zip: { ...base, name: "backup.zip" },
  large: { ...base, objectPath: "files/large.txt" },
  foreign: { ...base, bucketName: "foreign" },
};
let lookups = 0;


before(async () => {
  Object.assign(globalThis, {
    defineEventHandler: (fn: unknown) => fn,
    getRouterParams: (event: TestEvent) => ({ id: event.id }),
    getQuery: (event: TestEvent) => ({ inline: event.inline ? "1" : undefined }),
    getHeader: (event: TestEvent, key: string) => key === "range" ? event.range : undefined,
    setHeader: (event: TestEvent, key: string, value: string) => event.headers.set(key, value),
    setResponseStatus: (event: TestEvent, status: number) => { event.status = status; },
    createError: (opts: { status: number; message: string }) => Object.assign(new Error(opts.message), opts),
    requireUserSession: async (event: TestEvent) => {
      if (!event.session) throw Object.assign(new Error("Unauthorized"), { status: 401 });
      return { user: { id: "owner" } };
    },
    getFolder: async (id: keyof typeof records) => {
      lookups++;
      return records[id];
    },
  });
  setKvOverride(new MemoryKv());
  setDriverOverride("primary", driver);
  await bucketRepository.create({ id: "local", name: "files", userId: "owner", size: 0, count: 0, createdAt: 1, updatedAt: 1 });
  await driver.put(base.objectPath, new TextEncoder().encode("preview text"), { contentType: base.contentType });
  await driver.put(records.pdf.objectPath, new TextEncoder().encode("%PDF-example"), { contentType: "application/pdf" });
  await driver.put(records.large.objectPath, new Uint8Array(TEXT_PREVIEW_LIMIT + 1), { contentType: base.contentType });
});

async function request(options: Partial<TestEvent> = {}) {
  const event: TestEvent = { id: "text", session: true, inline: true, method: "GET", headers: new Headers(), ...options };
  const { default: handle } = await import("../api/files/download/[id].ts");
  const body = await handle(event as never);
  return { event, body };
}

test("authenticates before looking up inline or attachment requests", async () => {
  const before = lookups;
  for (const inline of [true, false]) {
    for (const id of ["text", "missing"]) {
      await assert.rejects(request({ id, session: false, inline }), { status: 401 });
    }
  }
  assert.equal(lookups, before);
});

test("returns 404 for a different bucket", async () => {
  await assert.rejects(request({ id: "foreign" }), { status: 404 });
});

test("serves inline text with a safe MIME and a private cache policy", async () => {
  const { event, body } = await request();
  assert.match(event.headers.get("content-disposition")!, /^inline; /);
  assert.equal(event.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(event.headers.get("cache-control"), "no-store");
  assert.equal(await new Response(body as ReadableStream).text(), "preview text");
});

test("streams an attachment with a UTF-8 filename while HEAD stays body-free", async () => {
  const probe = await request({ method: "HEAD", inline: false });
  assert.equal(probe.body, undefined);
  const { event, body } = await request({ inline: false });
  assert.match(event.headers.get("content-disposition")!, /^attachment; .*filename\*=UTF-8''%E8%AF%B4%E6%98%8E.txt$/);
  assert.equal(await new Response(body as ReadableStream).text(), "preview text");
});

test("rejects archives and checks real text size even if the index is stale", async () => {
  await assert.rejects(request({ id: "zip" }), { status: 415 });
  await assert.rejects(request({ id: "large" }), { status: 413 });
});

test("serves suffix byte ranges and rejects unsatisfiable ranges", async () => {
  const { event, body } = await request({ id: "pdf", range: "bytes=-7" });
  assert.equal(event.status, 206);
  assert.equal(event.headers.get("content-range"), "bytes 5-11/12");
  assert.equal(await new Response(body as ReadableStream).text(), "example");
  await assert.rejects(request({ id: "pdf", range: "bytes=12-" }), { status: 416 });
});
