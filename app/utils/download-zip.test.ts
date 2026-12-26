import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { DownloadZip, zipEnd, zipEntryHeader } from "./download-zip";

test("central records restore store entries, descriptors, safe names and CRC after a failed stream", async () => {
  const parts: Buffer[] = [];
  const zip = new DownloadZip({
    async write(bytes) { parts.push(Buffer.from(bytes)); },
    async truncate(size) { parts.splice(0, parts.length, Buffer.concat(parts).subarray(0, size)); },
  });
  const names = ["中文/x.txt", "中文/x (1).txt", "中文/x (2).txt", "C_/safe", "_"];
  for (const [i, name] of ["/../中文/x.txt", "..\\中文\\x.txt", "中文/x.txt", "C:\\..\\safe", "../"].entries()) {
    if (i === 1) {
      let reads = 0;
      assert.equal(await zip.add("bad", 10, new ReadableStream({
        pull(c) {
          if (reads++) c.error(new Error("network"));
          else c.enqueue(new Uint8Array(3));
        },
      })), false);
    }
    const data = Buffer.from(names[i]);
    assert.ok(await zip.add(name, data.length, new ReadableStream({
      start(c) { c.enqueue(data.slice(0, 1)); c.enqueue(data.slice(1)); c.close(); },
    })));
  }
  await zip.finish();
  const b = Buffer.concat(parts);
  const end = b.length - 22;
  assert.equal(b.readUInt32LE(end), 0x06054b50);
  assert.equal(b.readUInt16LE(end + 10), names.length);
  let pos = b.readUInt32LE(end + 16);
  let next = 0;
  for (const name of names) {
    assert.equal(b.readUInt32LE(pos), 0x02014b50);
    const local = b.readUInt32LE(pos + 42);
    assert.equal(local, next);
    assert.equal(b.readUInt32LE(local), 0x04034b50);
    assert.equal(b.readUInt16LE(local + 6), 0x808);
    assert.equal(b.readUInt16LE(local + 8), 0);
    const len = b.readUInt16LE(pos + 28);
    assert.equal(b.toString("utf8", pos + 46, pos + 46 + len), name);
    const size = b.readUInt32LE(pos + 24);
    const start = local + 30 + len;
    const desc = start + size;
    const data = b.subarray(start, desc);
    assert.equal(data.toString(), name);
    assert.equal(b.readUInt32LE(pos + 16), crc32(data));
    assert.equal(b.readUInt32LE(desc), 0x08074b50);
    assert.equal(b.readUInt32LE(desc + 4), crc32(data));
    assert.equal(b.readUInt32LE(desc + 8), size);
    assert.equal(b.readUInt32LE(desc + 12), size);
    next = desc + 16;
    pos += 46 + len;
  }
  assert.equal(pos, end);
});

test("ZIP64 size, offset, count, end record and locator", () => {
  const big = 2 ** 32 + 3;
  const name = new Uint8Array([97]);
  const local = Buffer.from(zipEntryHeader(name, big, 0));
  assert.equal(local.readUInt16LE(4), 45);
  assert.equal(local.readUInt32LE(18), 0xffffffff);
  assert.equal(local.readBigUInt64LE(35), BigInt(big));
  const central = Buffer.from(zipEntryHeader(name, big, big + 1, 0));
  assert.equal(central.readUInt32LE(42), 0xffffffff);
  assert.equal(central.readUInt16LE(47), 1);
  assert.equal(central.readBigUInt64LE(67), BigInt(big + 1));
  for (const [count, start] of [[65535, 100], [1, big], [2, big - 50]]) {
    const end = Buffer.from(zipEnd(count, start, 100));
    assert.equal(end.readUInt32LE(), 0x06064b50);
    assert.equal(end.readBigUInt64LE(32), BigInt(count));
    assert.equal(end.readBigUInt64LE(48), BigInt(start));
    assert.equal(end.readUInt32LE(56), 0x07064b50);
    assert.equal(end.readBigUInt64LE(64), BigInt(start + 100));
  }
});
