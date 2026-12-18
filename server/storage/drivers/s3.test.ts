import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret, decryptSecret } from "../../utils/storage-secret";
import { decodeObjectUrlPath, sanitizeObjectPath, assertMountPath, pathToId, idToPath } from "../../utils/object-path";
import { S3Driver } from "./s3";
import { displayStorageName, toPublicStorage } from "../../utils/storages";
import { SCHEMA_VERSION } from "../types";
import { PRIMARY_STORAGE } from "../../repositories/storage";
import { driverErrorHint } from "./errors";

describe("storage secrets", () => {
  it("round-trips encryption", async () => {
    process.env.NUXT_STORAGE_SECRET = "x".repeat(32);
    const packed = await encryptSecret("hello-secret");
    assert.match(packed, /^v2\.[a-f0-9]{32}\./);
    assert.equal(await decryptSecret(packed), "hello-secret");
    await assert.rejects(() => decryptSecret(packed, "y".repeat(32)));
  });
});

describe("object path", () => {
  it("rejects traversal", () => {
    assert.equal(sanitizeObjectPath("a/b"), "a/b");
    assert.throws(() => sanitizeObjectPath("../etc/passwd"));
    assert.throws(() => decodeObjectUrlPath("a/%2e%2e/b"));
    assert.equal(assertMountPath("b2-backup"), "b2-backup");
    assert.equal(assertMountPath("/Folder"), "folder");
    assert.equal(assertMountPath("Folder"), "folder");
    assert.equal(assertMountPath(" /My-Drive/ "), "my-drive");
    assert.equal(assertMountPath("///Deep///"), "deep");
    assert.equal(assertMountPath("Primary"), "primary");
    for (const invalid of ["", "/", "//", "a b", "a_b", "中文", "a.b", "a/b", "/a/b/", "-a", "a-", "a--b"]) {
      assert.throws(() => assertMountPath(invalid), /Invalid mount path/);
    }
    const id = pathToId("docs/a.txt");
    assert.equal(idToPath(id), "docs/a.txt");
  });
});

describe("default storage", () => {
  it("displays as System while keeping its internal id", () => {
    assert.equal(PRIMARY_STORAGE.name, "System");
    assert.equal(PRIMARY_STORAGE.id, "primary");
    assert.equal(PRIMARY_STORAGE.mountPath, "primary");
    assert.equal(toPublicStorage(PRIMARY_STORAGE).name, "System");
  });

  it("maps the legacy Primary label at display time only", () => {
    assert.equal(displayStorageName("Primary", "System"), "System");
    assert.equal(displayStorageName("Backup", "System"), "Backup");
    assert.equal(displayStorageName(undefined, "System"), undefined);
  });
});

describe("driver test hints", () => {
  it("never returns raw internal error strings", () => {
    assert.equal(driverErrorHint(new Error("Blob not found")), "unreachable");
    assert.equal(driverErrorHint(new Error("SignatureDoesNotMatch")), "credentials");
    assert.equal(driverErrorHint(new Error("NoSuchBucket")), "bucket");
    assert.equal(driverErrorHint(new Error("AccessDenied")), "permission");
  });
});

describe("public storage payload", () => {
  it("never includes secret", () => {
    const pub = toPublicStorage({
      schemaVersion: SCHEMA_VERSION,
      id: "s1",
      name: "B2",
      type: "s3",
      mountPath: "b2",
      readOnly: false,
      config: { endpoint: "https://s3.us-west-000.backblazeb2.com" },
      secret: "v1.should-not-leak",
      status: "ok",
      createdAt: 1,
      updatedAt: 1,
    });
    assert.equal(pub.hasSecret, true);
    assert.equal(JSON.stringify(pub).includes("v1.should-not-leak"), false);
    assert.equal((pub as any).secret, undefined);
  });
});

describe("S3 driver", () => {
  it("signs requests and parses delimiter listings", async () => {
    const calls: Request[] = [];
    const xml = `<?xml version="1.0"?>
<ListBucketResult>
  <IsTruncated>false</IsTruncated>
  <Contents><Key>docs/a.txt</Key><Size>12</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"abc"</ETag></Contents>
  <CommonPrefixes><Prefix>docs/sub/</Prefix></CommonPrefixes>
</ListBucketResult>`;
    const fetchImpl = async (input: Request | string) => {
      const req = typeof input === "string" ? new Request(input) : input;
      calls.push(req);
      return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } });
    };
    const driver = new S3Driver(
      "s3",
      {
        endpoint: "https://s3.us-west-000.backblazeb2.com",
        region: "us-west-000",
        bucket: "my-bucket",
        accessKeyId: "AKIA",
        secretAccessKey: "secret",
        forcePathStyle: true,
      },
      fetchImpl as typeof fetch
    );
    const listed = await driver.list("docs");
    assert.equal(listed.items.length, 2);
    assert.equal(listed.items[0].path, "docs/a.txt");
    assert.equal(listed.items[1].isDir, true);
    assert.ok(calls[0].headers.get("authorization")?.includes("AWS4-HMAC-SHA256"));
    assert.match(calls[0].url, /delimiter=%2F|delimiter=\//);
  });
});

it("S3 lists only descendants of a literal mount root", async () => {
  const root = "a+b[1].x";
  const xml = `<ListBucketResult>
    <Contents><Key>${root}/file</Key><Size>12</Size></Contents>
    <Contents><Key>${root}</Key></Contents>
    <Contents><Key>${root}/</Key></Contents>
    <Contents><Key>${root}-other/file</Key></Contents>
    <Contents><Key>ab1.x/file</Key></Contents>
    <CommonPrefixes><Prefix>${root}/dir/</Prefix></CommonPrefixes>
    <CommonPrefixes><Prefix>${root}/</Prefix></CommonPrefixes>
    <CommonPrefixes><Prefix>other/</Prefix></CommonPrefixes>
  </ListBucketResult>`;
  const driver = new S3Driver("s3", {
    endpoint: "https://1.1.1.1",
    region: "auto",
    bucket: "bucket",
    accessKeyId: "mock",
    secretAccessKey: "mock",
    rootPrefix: root,
    forcePathStyle: true,
  }, async (input) => {
    const req = new Request(input);
    assert.equal(new URL(req.url).searchParams.get("prefix"), root + "/");
    return new Response(xml);
  });
  const result = await driver.list("");
  assert.deepEqual(result.items.map(({ path, isDir }) => [path, isDir]), [["file", false], ["dir", true]]);
});
