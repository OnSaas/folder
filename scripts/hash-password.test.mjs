import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { derivePasswordHash } from "./hash-password.mjs";

const HASH_PATTERN = /^pbkdf2\$sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/;
const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), "hash-password.mjs");

const FAKE_PASSWORD_A = "fake-test-password-alpha-01";
const FAKE_PASSWORD_B = "fake-test-password-bravo-02";
const FAKE_SHORT_PASSWORD = "fake123";

function runFromEnv(env) {
  return spawnSync(process.execPath, [SCRIPT_PATH, "--from-env"], {
    env,
    encoding: "utf8",
  });
}

describe("hash-password", () => {
  it("produces the expected pbkdf2$sha256$100000 format", () => {
    const hash = derivePasswordHash(FAKE_PASSWORD_A);
    assert.match(hash, HASH_PATTERN);
    assert.equal(hash.includes(FAKE_PASSWORD_A), false);
  });

  it("is deterministic for the same password", () => {
    const first = derivePasswordHash(FAKE_PASSWORD_A);
    const second = derivePasswordHash(FAKE_PASSWORD_A);
    assert.equal(first, second);
  });

  it("produces distinct salts and hashes for different passwords", () => {
    const hashA = derivePasswordHash(FAKE_PASSWORD_A);
    const hashB = derivePasswordHash(FAKE_PASSWORD_B);
    assert.notEqual(hashA, hashB);
    const saltA = hashA.split("$")[3];
    const saltB = hashB.split("$")[3];
    assert.notEqual(saltA, saltB);
  });

  it("verifies correctly when recomputed with PBKDF2-SHA256", () => {
    const stored = derivePasswordHash(FAKE_PASSWORD_A);
    const [scheme, algo, iterRaw, saltHex, hashHex] = stored.split("$");
    assert.equal(scheme, "pbkdf2");
    assert.equal(algo, "sha256");
    assert.equal(Number(iterRaw), 100_000);

    const recomputed = pbkdf2Sync(
      FAKE_PASSWORD_A,
      Buffer.from(saltHex, "hex"),
      Number(iterRaw),
      32,
      "sha256"
    ).toString("hex");
    assert.equal(recomputed, hashHex);

    const wrong = pbkdf2Sync(
      FAKE_PASSWORD_B,
      Buffer.from(saltHex, "hex"),
      Number(iterRaw),
      32,
      "sha256"
    ).toString("hex");
    assert.notEqual(wrong, hashHex);
  });

  it("rejects empty, missing, and short passwords without echoing them", () => {
    assert.throws(() => derivePasswordHash(undefined));
    assert.throws(() => derivePasswordHash(""));
    assert.throws(
      () => derivePasswordHash(FAKE_SHORT_PASSWORD),
      (err) => err instanceof Error && !err.message.includes(FAKE_SHORT_PASSWORD)
    );
  });

  it("CLI --from-env outputs a single valid hash line without echoing the password", () => {
    const result = runFromEnv({
      PATH: process.env.PATH,
      ADMIN_PASSWORD: FAKE_PASSWORD_A,
    });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.includes(FAKE_PASSWORD_A), false);

    const lines = result.stdout.split("\n");
    assert.equal(lines.length, 2);
    assert.equal(lines[1], "");
    assert.match(lines[0], HASH_PATTERN);
    assert.equal(lines[0], derivePasswordHash(FAKE_PASSWORD_A));
  });

  it("CLI --from-env exits 1 when ADMIN_PASSWORD is empty, missing, or too short", () => {
    const emptyRes = runFromEnv({ PATH: process.env.PATH, ADMIN_PASSWORD: "" });
    assert.equal(emptyRes.status, 1);
    assert.equal(emptyRes.stdout, "");
    assert.ok(emptyRes.stderr.trim().length > 0);

    const missingRes = runFromEnv({ PATH: process.env.PATH });
    assert.equal(missingRes.status, 1);
    assert.equal(missingRes.stdout, "");
    assert.ok(missingRes.stderr.trim().length > 0);

    const shortRes = runFromEnv({
      PATH: process.env.PATH,
      ADMIN_PASSWORD: FAKE_SHORT_PASSWORD,
    });
    assert.equal(shortRes.status, 1);
    assert.equal(shortRes.stdout, "");
    assert.ok(shortRes.stderr.trim().length > 0);
    assert.equal(shortRes.stderr.includes(FAKE_SHORT_PASSWORD), false);
  });
});
