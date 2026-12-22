import { decodeObjectUrlPath, sanitizeObjectPath } from "./object-path";
import { nudgeAutoclean } from "../autoclean/nudge";
import { retentionAfterUpload } from "./retention";
import { withFileMutationLock } from "./file-mutation-lock";
import { createHash } from "node:crypto";
import { assertDisjointSystemPaths, planSystemCopy, prepareSystemWrite } from "../services/files";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { getJson } from "../storage/kv";
import { keys } from "../storage/keys";
import { davPasswordMatches } from "./dav-credentials";
import { recordDavUse } from "./dav-usage";
import { assertLiveParent, fileRepository } from "../repositories/file";
import {
  deleteFiles,
  ensurePath,
  moveFile,
} from "./db";
import { getDriver } from "../storage/drivers";
import { getContentType, cleanPath } from "../../shared/utils/helper";
import type { FileRecord } from "../storage/types";
import { tError } from "./i18n";
import {
  assertNotRateLimited,
  authRetryAfter,
  clearAuthFailures,
  clientIp,
  recordAuthFailure,
} from "./rate-limit";
import { withFileEventOutbox } from "./file-event-outbox";
import { isStateEntry } from "./state-folder";

export const DAV_ALLOW = "OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, COPY, MOVE, PROPFIND";

export const DAV_MOUNTS = ["/webdav", "/dav"] as const;

// Workers request bodies are capped by the platform (~100MB); enforce the same
// limit up front so oversized DAV PUTs fail fast with 413 instead of ooming.
export const DAV_MAX_PUT_BYTES = 100 * 1024 * 1024;

export function isDavPath(pathname: string) {
  const path = pathname || "/";
  return DAV_MOUNTS.some((mount) => path === mount || path.startsWith(`${mount}/`));
}

// Browser-origin allow list for DAV. Exact match only: no "*", no reflection of
// arbitrary origins, no suffix matching. The onme export page is the only
// browser client that talks to /dav directly.
export const DAV_CORS_ORIGINS = ["https://auth.oonn.me"] as const;

export const DAV_CORS_MAX_AGE = "86400";

export const DAV_CORS_ALLOWED_HEADERS = [
  "Authorization",
  "Content-Type",
  "Depth",
  "If-None-Match",
  "If-Match",
  "If-Modified-Since",
  "If-Unmodified-Since",
  "Destination",
  "Overwrite",
  "Range",
  "X-Requested-With",
] as const;

export const DAV_CORS_EXPOSED_HEADERS = [
  "Content-Length",
  "Content-Range",
  "ETag",
  "DAV",
  "Allow",
  "Retry-After",
  "Last-Modified",
  "WWW-Authenticate",
] as const;

export function davCorsOrigin(origin?: string | null) {
  if (!origin) return null;
  const value = origin.trim();
  return DAV_CORS_ORIGINS.includes(value as (typeof DAV_CORS_ORIGINS)[number]) ? value : null;
}

function appendVary(event: any, ...names: string[]) {
  const current = getResponseHeader(event, "vary");
  const parts = (Array.isArray(current) ? current.join(",") : String(current || ""))
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const seen = new Set(parts.map((part) => part.toLowerCase()));
  for (const name of names) {
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    parts.push(name);
  }
  if (parts.length) setResponseHeader(event, "Vary", parts.join(", "));
}

// Applies the CORS response headers for a real (non-preflight) DAV request.
// A non-allow-listed origin gets no Access-Control-Allow-* headers at all.
export function applyDavCors(event: any) {
  if (!isDavPath(getRequestURL(event).pathname)) return false;
  const origin = davCorsOrigin(getHeader(event, "origin"));
  if (!origin) return false;
  setResponseHeader(event, "Access-Control-Allow-Origin", origin);
  setResponseHeader(event, "Access-Control-Expose-Headers", DAV_CORS_EXPOSED_HEADERS.join(", "));
  // Deliberately no Access-Control-Allow-Credentials: browser clients send
  // credentials: "omit" plus an explicit Authorization header.
  appendVary(event, "Origin");
  return true;
}

// Answers a browser preflight before any auth work happens. Returns true when
// the request was fully handled here, false to fall through to handleDav.
export function davCorsPreflight(event: any) {
  if (!isDavPath(getRequestURL(event).pathname)) return false;
  if (getMethod(event).toUpperCase() !== "OPTIONS") return false;
  const origin = davCorsOrigin(getHeader(event, "origin"));
  if (!origin) return false;
  if (!getHeader(event, "access-control-request-method")) return false;
  setResponseHeader(event, "Access-Control-Allow-Origin", origin);
  setResponseHeader(event, "Access-Control-Allow-Methods", DAV_ALLOW);
  setResponseHeader(event, "Access-Control-Allow-Headers", DAV_CORS_ALLOWED_HEADERS.join(", "));
  setResponseHeader(event, "Access-Control-Max-Age", DAV_CORS_MAX_AGE);
  appendVary(event, "Origin", "Access-Control-Request-Method", "Access-Control-Request-Headers");
  setResponseStatus(event, 204);
  return true;
}

function mountOf(path: string) {
  for (const mount of DAV_MOUNTS) {
    if (path === mount || path.startsWith(`${mount}/`)) return mount;
  }
  return "/dav";
}

export function davMount(pathname: string) {
  return mountOf(pathname);
}

export function assertSafeRelPath(rel: string) {
  return sanitizeObjectPath(rel);
}

export function xmlEscape(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function parseBasicAuth(header?: string | null): { user: string; pass: string } | null {
  if (!header || !header.startsWith("Basic ")) return null;
  try {
    const decoded = atob(header.slice(6).trim());
    const idx = decoded.indexOf(":");
    if (idx < 0) return null;
    return { user: decoded.slice(0, idx), pass: decoded.slice(idx + 1) };
  } catch {
    return null;
  }
}

export function davRelPath(pathname: string, mount?: string) {
  let path = pathname;
  const prefix = mount || mountOf(path);
  if (path === prefix || path.startsWith(`${prefix}/`)) {
    path = path.slice(prefix.length);
  }
  path = path.replace(/^\/+|\/+$/g, "");
  return decodeObjectUrlPath(path);
}

export function hrefFor(rel: string, mount = "/dav") {
  const clean = rel.replace(/^\/+|\/+$/g, "");
  return clean
    ? `${mount}/${clean.split("/").map(encodeURIComponent).join("/")}`
    : `${mount}/`;
}

function rfc1123(ms: number) {
  return new Date(ms).toUTCString();
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

export function propfindXml(
  items: Array<{
    href: string;
    isCollection: boolean;
    displayName: string;
    contentType?: string;
    size?: number;
    createdAt: number;
    updatedAt: number;
    etag?: string;
  }>
) {
  const responses = items
    .map((item) => {
      const resource =
        item.isCollection
          ? `<D:resourcetype><D:collection/></D:resourcetype>`
          : `<D:resourcetype/>`;
      const length = item.isCollection
        ? ""
        : `<D:getcontentlength>${item.size || 0}</D:getcontentlength>`;
      const type = item.isCollection
        ? `<D:getcontenttype>httpd/unix-directory</D:getcontenttype>`
        : `<D:getcontenttype>${xmlEscape(item.contentType || "application/octet-stream")}</D:getcontenttype>`;
      const etag = item.etag ? `<D:getetag>${xmlEscape(item.etag)}</D:getetag>` : "";
      return `<D:response>
<D:href>${xmlEscape(item.href)}</D:href>
<D:propstat>
<D:prop>
<D:displayname>${xmlEscape(item.displayName)}</D:displayname>
${resource}
${length}
${type}
<D:getlastmodified>${rfc1123(item.updatedAt)}</D:getlastmodified>
<D:creationdate>${iso(item.createdAt)}</D:creationdate>
${etag}
</D:prop>
<D:status>HTTP/1.1 200 OK</D:status>
</D:propstat>
</D:response>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">${responses}</D:multistatus>`;
}

// Username is not checked. Any username plus one enabled password is enough.
// The displayed name lives in its own KV key and is only a hint in Settings.
export async function resolveDavUser(_username: string, password: string) {
  if (!password) return null;
  const ownerId = (await getJson<string>(keys.owner())) || "owner";
  const user = await userRepository.getDavUser(ownerId);
  if (!user) return null;
  const credentials = user.davCredentials?.filter((credential) => credential.enabled) ?? [];
  for (const credential of credentials) {
    if (await davPasswordMatches(credential, password)) {
      const bucket = await bucketRepository.getByUser(user.id);
      if (!bucket) return null;
      return { user, bucket, credential };
    }
  }
  return null;
}

function fileHref(file: FileRecord, bucketName: string, mount: string) {
  const rel = file.path.startsWith(bucketName + "/")
    ? file.path.slice(bucketName.length + 1)
    : file.path === bucketName
      ? ""
      : file.path;
  const href = hrefFor(rel, mount);
  return file.type === "folder" && !href.endsWith("/") ? `${href}/` : href;
}

function toPropItem(file: FileRecord, bucketName: string, mount: string) {
  return {
    href: fileHref(file, bucketName, mount),
    isCollection: file.type === "folder",
    displayName: file.name,
    contentType: file.contentType,
    size: file.size,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
    etag: `"${file.id}-${file.updatedAt}"`,
  };
}

async function resolveNode(bucketName: string, rel: string) {
  if (!rel) return { kind: "root" as const, file: null };
  const path = cleanPath(`${bucketName}/${rel}`);
  const file = await fileRepository.getByPath(bucketName, path);
  if (!file) return { kind: "missing" as const, file: null, path };
  return { kind: file.type === "folder" ? ("folder" as const) : ("file" as const), file, path };
}

const DEST_MISSING = "Destination required" as const;
const DEST_OTHER_HOST = "Destination is on another host" as const;

// True only for the literal "*" precondition; entity-tag lists are not used by
// the DAV clients we serve and stay unhandled.
export function ifNoneMatchStar(event: any) {
  return (getHeader(event, "if-none-match") || "").trim() === "*";
}

export function destinationRel(
  event: any,
  destHeader: string | undefined
): string | null | typeof DEST_OTHER_HOST {
  if (!destHeader) return null;
  const target = destHeader.trim();
  if (target.startsWith("/") && !target.startsWith("//")) return davRelPath(target.split(/[?#]/, 1)[0]);
  const absolute = /^(https?:\/\/[^/\\?#]+)([^?#]*)/i.exec(target);
  if (!absolute) throw createError({ status: 400, message: "Invalid Destination" });
  let authority: URL;
  try {
    authority = new URL(absolute[1]);
  } catch {
    throw createError({ status: 400, message: "Invalid Destination" });
  }
  if (authority.host !== getRequestURL(event).host || authority.username || authority.password) return DEST_OTHER_HOST;
  return davRelPath(absolute[2] || "/");
}

// Single-range parser for the Range header on file GETs.
export function parseRange(
  header: string,
  size: number
): { start: number; end: number } | "invalid" | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return undefined;
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return undefined;
  let start: number;
  let end: number;
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (suffix === 0) return "invalid";
    start = size === 0 ? 0 : Math.max(0, size - suffix);
    end = size === 0 ? 0 : size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? (size === 0 ? 0 : size - 1) : Number(rawEnd);
  }
  if (size === 0) return start === 0 && end === 0 ? { start: 0, end: 0 } : "invalid";
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  if (start >= size || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

export async function handleDav(event: any) {
  const method = getMethod(event).toUpperCase();
  const url = getRequestURL(event);
  const requestTarget = event.node?.req?.originalUrl || event.node?.req?.url || event.path;
  const pathname = typeof requestTarget === "string" && isDavPath(requestTarget.split("?")[0])
    ? requestTarget.split("?")[0]
    : url.pathname;
  const mount = davMount(pathname);
  const rel = assertSafeRelPath(davRelPath(pathname, mount));
  if (isStateEntry(rel)) {
    const read = method === "GET" || method === "HEAD" || method === "PROPFIND" || method === "OPTIONS";
    throw createError({
      status: read ? 404 : 400,
      message: read ? "Not Found" : "The name .folder is reserved at the system root",
    });
  }

  // Only class 1 is implemented (no server-side locking); do not advertise more.
  setResponseHeader(event, "DAV", "1");
  setResponseHeader(event, "Allow", DAV_ALLOW);
  setResponseHeader(event, "MS-Author-Via", "DAV");
  setResponseHeader(event, "Accept-Ranges", "bytes");

  if (method === "OPTIONS") {
    setResponseStatus(event, 200);
    return "";
  }

  const creds = parseBasicAuth(getHeader(event, "authorization"));
  if (!creds) {
    setResponseHeader(event, "WWW-Authenticate", 'Basic realm="Folder DAV"');
    throw createError({ status: 401, message: tError(event, "errors.unauthorized") });
  }
  const ip = clientIp(event);
  const limited = await assertNotRateLimited("dav", ip);
  if (limited.limited) {
    setResponseHeader(event, "Retry-After", authRetryAfter(limited.start));
    throw createError({ status: 429, message: tError(event, "errors.tooManyAttempts") });
  }
  const session = await resolveDavUser(creds.user, creds.pass);
  if (!session) {
    const next = await recordAuthFailure("dav", ip);
    setResponseHeader(event, "WWW-Authenticate", 'Basic realm="Folder DAV"');
    if (next.limited) {
      setResponseHeader(event, "Retry-After", authRetryAfter(next.start));
      throw createError({ status: 429, message: tError(event, "errors.tooManyAttempts") });
    }
    throw createError({ status: 401, message: tError(event, "errors.unauthorized") });
  }
  recordDavUse(event, session.user.id, session.credential);
  if (limited.count > 0) await clearAuthFailures("dav", ip);

  const { user, bucket } = session;
  const node = await resolveNode(bucket.name, rel);
  const overwrite = (getHeader(event, "overwrite") || "T").toUpperCase() !== "F";
  const depth = (getHeader(event, "depth") || "infinity").toLowerCase();

  if (method === "PROPFIND") {
    if (node.kind === "missing") throw createError({ status: 404, message: "Not Found" });
    const items = [];
    if (node.kind === "root") {
      items.push({
        href: `${mount}/`,
        isCollection: true,
        displayName: "Folder",
        createdAt: bucket.createdAt,
        updatedAt: bucket.updatedAt,
        etag: `"${bucket.id}-${bucket.updatedAt}"`,
      });
      if (depth !== "0") {
        const children = await fileRepository.listChildren(bucket.name, "root");
        for (const child of children.filter((c) => !c.deletedAt)) {
          items.push(toPropItem(child, bucket.name, mount));
        }
      }
    } else if (node.file) {
      items.push(toPropItem(node.file, bucket.name, mount));
      if (node.kind === "folder" && depth !== "0") {
        const children = await fileRepository.listChildren(bucket.name, node.file.id);
        for (const child of children.filter((c) => !c.deletedAt)) {
          items.push(toPropItem(child, bucket.name, mount));
        }
      }
    }
    setResponseStatus(event, 207);
    setResponseHeader(event, "Content-Type", "application/xml; charset=utf-8");
    return propfindXml(items);
  }

  if (method === "GET" || method === "HEAD") {
    if (node.kind === "root" || node.kind === "folder") {
      const children =
        node.kind === "root"
          ? await fileRepository.listChildren(bucket.name, "root")
          : await fileRepository.listChildren(bucket.name, node.file!.id);
      const listing = children
        .filter((c) => !c.deletedAt)
        .map((c) => `${c.type === "folder" ? "d" : "-"} ${c.name}`)
        .join("\n");
      setResponseHeader(event, "Content-Type", "text/plain; charset=utf-8");
      if (method === "HEAD") return "";
      return listing + (listing ? "\n" : "");
    }
    if (node.kind !== "file" || !node.file) throw createError({ status: 404, message: "Not Found" });
    setResponseHeader(event, "Content-Type", node.file.contentType || "application/octet-stream");
    setResponseHeader(event, "Content-Length", String(node.file.size || 0));
    setResponseHeader(event, "ETag", `"${node.file.id}-${node.file.updatedAt}"`);
    setResponseHeader(event, "Last-Modified", rfc1123(node.file.updatedAt));
    if (method === "HEAD") return "";
    const driver = getDriver(node.file.storageId || "primary");
    const size = node.file.size || 0;
    const rangeHeader = getHeader(event, "range");
    const range =
      driver.caps.range && rangeHeader ? parseRange(rangeHeader, size) : undefined;
    if (range === "invalid") {
      setResponseHeader(event, "Content-Range", `bytes */${size}`);
      throw createError({ status: 416, message: "Range Not Satisfiable" });
    }
    const blob = await driver.get(node.file.path, { range, legacyRead: true });
    if (!blob) throw createError({ status: 404, message: "Not Found" });
    if (range) {
      setResponseStatus(event, 206);
      setResponseHeader(
        event,
        "Content-Range",
        `bytes ${range.start}-${range.end}/${size}`
      );
      setResponseHeader(event, "Content-Length", String(range.end - range.start + 1));
    }
    return blob.body;
  }

  if (method === "MKCOL") {
    if (node.kind !== "missing") throw createError({ status: 405, message: "Method Not Allowed" });
    const fullPath = cleanPath(`${bucket.name}/${rel}`);
    const parentRel = rel.split("/").slice(0, -1).join("/");
    const parent = await resolveNode(bucket.name, parentRel);
    if (parentRel && parent.kind === "missing") throw createError({ status: 409, message: "Conflict" });
    await withFileEventOutbox(`dav:${mount}`, () => ensurePath(bucket.name, fullPath, user.id));
    setResponseStatus(event, 201);
    setResponseHeader(event, "Location", hrefFor(rel, mount) + "/");
    return "";
  }

  if (method === "PUT") {
    if (node.kind === "folder" || node.kind === "root") {
      throw createError({ status: 405, message: "Method Not Allowed" });
    }
    // RFC 7232: If-None-Match: * means "only create, never overwrite".
    if (ifNoneMatchStar(event) && node.kind !== "missing") {
      throw createError({ status: 412, message: "Precondition Failed" });
    }
    const declaredLength = Number(getHeader(event, "content-length") || 0);
    if (declaredLength > DAV_MAX_PUT_BYTES) {
      throw createError({
        status: 413,
        message: `Request body exceeds the ${DAV_MAX_PUT_BYTES} byte limit`,
      });
    }
    const fullPath = cleanPath(`${bucket.name}/${rel}`);
    const raw = await readRawBody(event, false);
    let bytes: Uint8Array;
    if (!raw) bytes = new Uint8Array();
    else if (typeof raw === "string") bytes = new TextEncoder().encode(raw);
    else bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
    if (bytes.byteLength > DAV_MAX_PUT_BYTES) {
      throw createError({
        status: 413,
        message: `Request body exceeds the ${DAV_MAX_PUT_BYTES} byte limit`,
      });
    }
    const contentType = getHeader(event, "content-type") || getContentType(fullPath);
    await withFileMutationLock(bucket.name, async () => {
      const write = await prepareSystemWrite({
        bucketName: bucket.name, path: fullPath, userId: user.id,
        id: crypto.randomUUID(), source: `dav:${mount}`, op: "put",
      });
      const target = await write.put(bytes, { contentType, size: bytes.byteLength });
      if (target.size !== bytes.byteLength) throw new Error("目标文件大小不匹配");
      const saved = await write.commit(target, createHash("sha256").update(bytes).digest("hex"));
      await retentionAfterUpload(bucket, saved.parentId, "dav");
    });
    await nudgeAutoclean(event);
    setResponseStatus(event, node.kind === "file" ? 204 : 201);
    return "";
  }

  if (method === "DELETE") {
    if (node.kind === "root" || node.kind === "missing" || !node.file) {
      throw createError({ status: 404, message: "Not Found" });
    }
    const removedId = node.file.id;
    await withFileMutationLock(bucket.name, () =>
      withFileEventOutbox(`dav:${mount}`, () => deleteFiles(bucket.name, [removedId])));
    setResponseStatus(event, 204);
    return "";
  }

  if (method === "COPY" || method === "MOVE") return withFileMutationLock(bucket.name, async () => {
    if (node.kind === "root" || node.kind === "missing" || !node.file) {
      throw createError({ status: 404, message: "Not Found" });
    }
    const destRel = destinationRel(event, getHeader(event, "destination"));
    if (destRel === null) throw createError({ status: 400, message: "Destination required" });
    if (destRel === DEST_OTHER_HOST) {
      // RFC 4918 §10.4: refuse cross-host Destination instead of acting on it.
      throw createError({ status: 502, message: DEST_OTHER_HOST });
    }
    assertSafeRelPath(destRel);
    if (isStateEntry(destRel)) {
      throw createError({ status: 400, message: "The name .folder is reserved at the system root" });
    }
    const dest = await resolveNode(bucket.name, destRel);
    if (dest.kind !== "missing" && !overwrite) {
      throw createError({ status: 412, message: "Precondition Failed" });
    }
    const destFull = cleanPath(`${bucket.name}/${destRel}`);
    if (dest.kind === "root") throw createError({ status: 409, message: "Conflict" });
    assertDisjointSystemPaths(node.file, destFull, dest.file);
    const destName = destRel.split("/").pop() || node.file.name;
    const destParentRel = destRel.split("/").slice(0, -1).join("/");
    const destParent = destParentRel
      ? await fileRepository.getByPath(bucket.name, cleanPath(`${bucket.name}/${destParentRel}`))
      : null;
    if (destParentRel && (!destParent || destParent.deletedAt || destParent.type !== "folder")) {
      throw createError({ status: 409, message: "Conflict" });
    }
    const parentId = destParentRel ? destParent!.id : "root";
    const file = node.file;
    const ancestry = new Map((await fileRepository.listByUser(user.id)).map(row => [row.id, row]));
    assertLiveParent(ancestry, file, parentId);
    if (dest.file) assertLiveParent(ancestry, dest.file, file.parentId);
    const copy = method === "COPY" ? await planSystemCopy(bucket.name, file, destFull, user.id) : undefined;
    if (dest.file && overwrite) {
      const id = dest.file.id;
      await withFileEventOutbox(`dav:${mount}`, () => deleteFiles(bucket.name, [id]));
    }
    if (copy) {
      await withFileEventOutbox(`dav:${mount}`, copy, { copyFrom: file.path });
    } else {
      await withFileEventOutbox(`dav:${mount}`, async () => {
        await moveFile(bucket.name, file.id, parentId, destName);
      }, { move: true });
    }
    setResponseStatus(event, dest.kind === "missing" ? 201 : 204);
    return "";
  });

  // PROPPATCH/LOCK/UNLOCK are not implemented: fall through to 405 instead of
  // pretending to succeed, and they are not advertised in Allow/DAV headers.
  throw createError({ status: 405, message: "Method Not Allowed" });
}
