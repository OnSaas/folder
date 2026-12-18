function fail(message: string): never {
  if (typeof createError === "function") {
    throw createError({ status: 400, message });
  }
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = 400;
  throw err;
}

export function assertMountPath(mountPath: string) {
  const normalized = String(mountPath ?? "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)) {
    fail("Invalid mount path");
  }
  return normalized;
}

const invalidPathCharacter = /[\\\u0000-\u001f\u007f-\u009f]/;

export function assertObjectName(name: string) {
  if (typeof name !== "string" || !name || name === "." || name === ".." || name.includes("/") || invalidPathCharacter.test(name)) {
    fail("Invalid file name");
  }
  return name;
}

// JSON, parsed query parameters, IDs and driver keys already contain literal names.
export function sanitizeObjectPath(input: string | undefined | null) {
  if (input != null && typeof input !== "string") fail("Invalid path");
  const parts = (input ?? "").split("/").filter(Boolean);
  for (const part of parts) assertObjectName(part);
  return parts.join("/");
}

// URL path segments are decoded individually so encoded separators cannot create segments.
export function decodeObjectUrlPath(path: string) {
  return path.split("/").map(segment => {
    if (!segment) return "";
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      fail("Invalid path encoding");
    }
    return assertObjectName(decoded);
  }).join("/");
}

export function parentObjectPath(path: string) {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

export function pathToId(path: string) {
  const bytes = new TextEncoder().encode(path);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function idToPath(id: string) {
  const padded = id.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((id.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return sanitizeObjectPath(new TextDecoder().decode(bytes));
}
