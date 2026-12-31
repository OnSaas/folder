#!/usr/bin/env node
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ITERATIONS = 100_000;
export const KEY_LENGTH = 32;
export const SALT_LENGTH = 16;
export const MIN_PASSWORD_LENGTH = 8;

// Domain separator for deterministic salt derivation in --from-env mode.
// Same ADMIN_PASSWORD across repeated deployments must yield the exact same
// NUXT_ADMIN_PASSWORD_HASH so the session password fingerprint stays stable
// and active users are not logged out on every deploy. Changing ADMIN_PASSWORD
// changes both salt and hash, invalidating all old sessions.
const ENV_SALT_DOMAIN = "folder-admin-password:v1:";

function assertValidPassword(password) {
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Password is required and must not be empty");
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
}

function formatHash(password, salt) {
  const hash = pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH, "sha256");
  return `pbkdf2$sha256$${ITERATIONS}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function derivePasswordHash(password) {
  assertValidPassword(password);
  const salt = createHash("sha256")
    .update(ENV_SALT_DOMAIN + password, "utf8")
    .digest()
    .subarray(0, SALT_LENGTH);
  return formatHash(password, salt);
}

function promptHidden(question) {
  return new Promise((resolvePrompt) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const stdin = process.stdin;
    const mute = () => {
      const raw = stdin.isRaw;
      if (stdin.isTTY) stdin.setRawMode(true);
      let value = "";
      const onData = (char) => {
        const s = char.toString("utf8");
        if (s === "\n" || s === "\r" || s === "\u0004") {
          stdin.removeListener("data", onData);
          if (stdin.isTTY) stdin.setRawMode(!!raw);
          rl.close();
          process.stdout.write("\n");
          resolvePrompt(value);
          return;
        }
        if (s === "\u0003") process.exit(1);
        if (s === "\u007f") {
          value = value.slice(0, -1);
          return;
        }
        value += s;
      };
      process.stdout.write(question);
      stdin.on("data", onData);
    };
    if (!stdin.isTTY) {
      let data = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (chunk) => {
        data += chunk;
      });
      stdin.on("end", () => {
        rl.close();
        resolvePrompt(String(data).replace(/\r?\n$/, ""));
      });
      return;
    }
    mute();
  });
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(entry));
  } catch {
    return pathToFileURL(resolve(entry)).href === import.meta.url;
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--from-env") {
    try {
      const hash = derivePasswordHash(process.env.ADMIN_PASSWORD);
      process.stdout.write(`${hash}\n`);
    } catch {
      console.error(
        `Invalid ADMIN_PASSWORD: must be set and at least ${MIN_PASSWORD_LENGTH} characters`
      );
      process.exit(1);
    }
    return;
  }

  if (args.length > 0) {
    console.error("Usage: node scripts/hash-password.mjs [--from-env]");
    process.exit(1);
  }

  const password = await promptHidden("Password: ");
  if (!password) {
    console.error("Empty password");
    process.exit(1);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error("密码至少需要 8 位");
    process.exit(1);
  }
  const salt = randomBytes(SALT_LENGTH);
  process.stdout.write(`${formatHash(password, salt)}\n`);
}

if (isDirectRun()) {
  await main();
}
