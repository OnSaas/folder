import { createHash } from "node:crypto";

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64urlEncode(bytes: Uint8Array) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(text: string) {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let warnedFallback = false;

function storageConfig() {
  const env = {
    dedicated: process.env.NUXT_STORAGE_SECRET,
    session: process.env.NUXT_SESSION_PASSWORD,
    previous: process.env.NUXT_STORAGE_SECRET_PREVIOUS,
  };
  if (typeof useRuntimeConfig !== "function") return env;
  const config = useRuntimeConfig();
  return {
    dedicated: config.storageSecret as string || env.dedicated,
    session: (config.session as { password?: string })?.password || env.session,
    previous: config.storageSecretPrevious || env.previous,
  };
}

export function getStorageSecret() {
  const { dedicated, session } = storageConfig();
  if (dedicated) return dedicated;
  if (session && !warnedFallback) {
    warnedFallback = true;
    console.warn("Storage encryption uses the session password. Configure an independent storage secret before rotating the session password");
  }
  return session || "";
}

export function storageKeyId(secret: string) {
  return createHash("sha256").update("folder-storage-key-id:").update(secret).digest("hex").slice(0, 32);
}

export function storageReadSecrets(explicit?: string): string[] {
  if (explicit !== undefined) return explicit ? [explicit] : [];
  const current = getStorageSecret();
  const { previous } = storageConfig();
  const legacy: unknown = typeof previous === "string" && previous ? JSON.parse(previous) : previous || [];
  if (!Array.isArray(legacy) || legacy.some(value => typeof value !== "string" || !value)) {
    throw new Error("Previous storage secrets must be a JSON array of nonempty strings");
  }
  return [...new Set([current, ...legacy].filter(Boolean))];
}

let cachedKey: { secret: string; key: CryptoKey } | undefined;

async function aesKey(secret: string) {
  if (cachedKey?.secret === secret) return cachedKey.key;
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode("folder-storage-v1"),
      info: enc.encode("aes-gcm"),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  cachedKey = { secret, key };
  return key;
}

export async function encryptSecret(plain: string, secret = getStorageSecret()) {
  if (!secret) throw new Error("storage secret is not configured");
  const key = await aesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plain))
  );
  return `v2.${storageKeyId(secret)}.${b64urlEncode(iv)}.${b64urlEncode(ct)}`;
}

export async function decryptSecret(packed: string, secret?: string) {
  const parts = packed.split(".");
  const candidates = storageReadSecrets(secret);
  let iv: Uint8Array;
  let ct: Uint8Array;
  if (parts.length === 4 && parts[0] === "v2") {
    const matched = candidates.find(value => storageKeyId(value) === parts[1]);
    if (!matched) throw new Error("Storage encryption key is unavailable");
    candidates.splice(0, candidates.length, matched);
    iv = b64urlDecode(parts[2]);
    ct = b64urlDecode(parts[3]);
  } else if (parts.length === 3 && parts[0] === "v1") {
    iv = b64urlDecode(parts[1]);
    ct = b64urlDecode(parts[2]);
  } else {
    throw new Error("invalid secret payload");
  }
  for (const candidate of candidates) {
    const key = await aesKey(candidate);
    try {
      return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct));
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "OperationError") throw error;
    }
  }
  throw new Error("Unable to decrypt storage secret");
}

export async function reencryptSecret(packed: string) {
  return encryptSecret(await decryptSecret(packed));
}
