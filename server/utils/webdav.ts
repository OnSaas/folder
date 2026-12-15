import { parsePasswordHash, verifyPassword } from "./password";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import {
  deleteFiles,
  ensurePath,
  insertUpdateFile,
  moveFile,
  renameFile,
} from "./db";
import { copyBlob } from "./blob";
import { getDriver } from "../storage/drivers";
import { getContentType, cleanPath } from "../../shared/utils/helper";
import type { FileRecord } from "../storage/types";
import { tError } from "./i18n";
import {
  assertNotRateLimited,
  clearAuthFailures,
  clientIp,
  recordAuthFailure,
} from "./rate-limit";
import { recordFileEvent } from "./file-events";

export const DAV_ALLOW = "OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, COPY, MOVE, PROPFIND";

export const DAV_MOUNTS = ["/webdav", "/dav"] as const;

// Workers request bodies are capped by the platform (~100MB); enforce the same
// limit up front so oversized DAV PUTs fail fast with 413 instead of ooming.
export const DAV_MAX_PUT_BYTES = 100 * 1024 * 1024;

export function isDavPath(pathname: string) {
  const path = pathname || "/";
  return DAV_MOUNTS.some((mount) => path === mount || path.startsWith(`${mount}/`));
}

function safeDecode(pathname: string) {
  try {
    return decodeURIComponent(pathname || "/");
  } catch {
    throw createError({ status: 400, message: "Invalid path encoding" });
  }
}

function mountOf(path: string) {
  for (const mount of DAV_MOUNTS) {
    if (path === mount || path.startsWith(`${mount}/`)) return mount;
  }
  return "/dav";
}

export function davMount(pathname: string) {
  return mountOf(safeDecode(pathname));
}

export function assertSafeRelPath(rel: string) {
  const segments = rel.split("/");
  for (const segment of segments) {
    if (segment === "." || segment === ".." || segment.includes("\0")) {
      throw createError({ status: 400, message: "Invalid path" });
    }
  }
  return rel;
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

export async function sha256Hex(value: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

export function davRelPath(pathname: string, mount?: string) {
  let path = safeDecode(pathname);
  const prefix = mount || mountOf(path);
  if (path === prefix || path.startsWith(`${prefix}/`)) {
    path = path.slice(prefix.length);
  }
  path = path.replace(/^\/+|\/+$/g, "");
  return path;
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

export async function resolveDavUser(username: string, password: string) {
  const user = await userRepository.getByDavUsername(username);
  if (!user) return null;
  if (user.davPassword) {
    if (!timingSafeEqual(password, user.davPassword)) return null;
  } else if (user.davPasswordHash && parsePasswordHash(user.davPasswordHash)) {
    if (!await verifyPassword(password, user.davPasswordHash)) return null;
  } else if (user.davPasswordHash) {
    const hash = await sha256Hex(password);
    if (!timingSafeEqual(hash, user.davPasswordHash)) return null;
  } else {
    return null;
  }
  const bucket = await bucketRepository.getByUser(user.id);
  if (!bucket) return null;
  return { user, bucket };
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

export function destinationRel(
  event: any,
  destHeader: string | undefined
): string | null | typeof DEST_OTHER_HOST {
  if (!destHeader) return null;
  try {
    const base = getRequestURL(event);
    const dest = new URL(destHeader, base);
    if (dest.host && dest.host !== base.host) return DEST_OTHER_HOST;
    return davRelPath(dest.pathname);
  } catch {
    // Absolute URL parse failed; treat as a plain path.
    return davRelPath(destHeader);
  }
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

async function copyNode(
  bucketName: string,
  file: FileRecord,
  destFullPath: string,
  userId: string
) {
  if (file.type === "folder") {
    await ensurePath(bucketName, destFullPath, userId);
    const children = await fileRepository.listChildren(bucketName, file.id);
    for (const child of children.filter((c) => !c.deletedAt)) {
      await copyNode(bucketName, child, `${destFullPath}/${child.name}`, userId);
    }
    return;
  }
  await copyBlob(file.path, destFullPath);
  await insertUpdateFile(bucketName, "root", {
    fullPath: destFullPath,
    contentType: file.contentType,
    size: file.size,
    userId,
  });
}

export async function handleDav(event: any) {
  const method = getMethod(event).toUpperCase();
  const url = getRequestURL(event);
  const mount = davMount(url.pathname);
  const rel = assertSafeRelPath(davRelPath(url.pathname, mount));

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
    throw createError({ status: 429, message: tError(event, "errors.tooManyAttempts") });
  }
  const session = await resolveDavUser(creds.user, creds.pass);
  if (!session) {
    const next = await recordAuthFailure("dav", ip);
    setResponseHeader(event, "WWW-Authenticate", 'Basic realm="Folder DAV"');
    if (next.limited) {
      throw createError({ status: 429, message: tError(event, "errors.tooManyAttempts") });
    }
    throw createError({ status: 401, message: tError(event, "errors.unauthorized") });
  }
  await clearAuthFailures("dav", ip);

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
    const blob = await driver.get(node.file.path, range ? { range } : undefined);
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
    await ensurePath(bucket.name, fullPath, user.id);
    const created = await fileRepository.getByPath(bucket.name, fullPath);
    await recordFileEvent({
      op: "mkdir",
      source: `dav:${mount}`,
      bucketName: bucket.name,
      path: fullPath,
      version: created ? `${created.id}:${created.updatedAt}` : Date.now(),
      fileId: created?.id || null,
      userId: user.id,
    });
    setResponseStatus(event, 201);
    setResponseHeader(event, "Location", hrefFor(rel, mount) + "/");
    return "";
  }

  if (method === "PUT") {
    if (node.kind === "folder" || node.kind === "root") {
      throw createError({ status: 405, message: "Method Not Allowed" });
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
    await getDriver().put(fullPath, bytes, { contentType, size: bytes.byteLength });
    const parentRel = rel.split("/").slice(0, -1).join("/");
    const parent = parentRel
      ? await fileRepository.getByPath(bucket.name, cleanPath(`${bucket.name}/${parentRel}`))
      : { id: "root" };
    const saved = await insertUpdateFile(bucket.name, parent?.id || "root", {
      fullPath,
      contentType,
      size: bytes.byteLength,
      userId: user.id,
    });
    await recordFileEvent({
      op: "put",
      source: `dav:${mount}`,
      bucketName: bucket.name,
      path: fullPath,
      version: `${saved.id}:${new Date(saved.updatedAt).getTime()}`,
      fileId: saved.id,
      size: bytes.byteLength,
      userId: user.id,
    });
    setResponseStatus(event, node.kind === "file" ? 204 : 201);
    return "";
  }

  if (method === "DELETE") {
    if (node.kind === "root" || node.kind === "missing" || !node.file) {
      throw createError({ status: 404, message: "Not Found" });
    }
    const deletedAt = Date.now();
    const removedPath = node.file.path;
    const removedId = node.file.id;
    await deleteFiles(bucket.name, [removedId]);
    await recordFileEvent({
      op: "delete",
      source: `dav:${mount}`,
      bucketName: bucket.name,
      path: removedPath,
      version: `${removedId}:${deletedAt}`,
      fileId: removedId,
      userId: user.id,
    });
    setResponseStatus(event, 204);
    return "";
  }

  if (method === "COPY" || method === "MOVE") {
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
    const dest = await resolveNode(bucket.name, destRel);
    if (dest.kind !== "missing" && !overwrite) {
      throw createError({ status: 412, message: "Precondition Failed" });
    }
    if (dest.kind !== "missing" && dest.file && overwrite) {
      await deleteFiles(bucket.name, [dest.file.id]);
    }
    const destFull = cleanPath(`${bucket.name}/${destRel}`);
    const destName = destRel.split("/").pop() || node.file.name;
    const destParentRel = destRel.split("/").slice(0, -1).join("/");
    const destParent = destParentRel
      ? await fileRepository.getByPath(bucket.name, cleanPath(`${bucket.name}/${destParentRel}`))
      : null;
    if (destParentRel && (!destParent || destParent.type !== "folder")) {
      throw createError({ status: 409, message: "Conflict" });
    }
    const parentId = destParentRel ? destParent!.id : "root";
    if (method === "COPY") {
      await copyNode(bucket.name, node.file, destFull, user.id);
      const copied = await fileRepository.getByPath(bucket.name, destFull);
      await recordFileEvent({
        op: "copy",
        source: `dav:${mount}`,
        bucketName: bucket.name,
        path: destFull,
        version: copied ? `${copied.id}:${copied.updatedAt}` : Date.now(),
        previousPath: node.file.path,
        fileId: copied?.id || null,
        size: node.file.type === "folder" ? null : node.file.size,
        userId: user.id,
      });
    } else {
      const previousPath = node.file.path;
      await moveFile(bucket.name, node.file.id, parentId);
      if (destName !== node.file.name) {
        await renameFile(bucket.name, node.file.id, destName);
      }
      const moved = await fileRepository.get(node.file.id);
      await recordFileEvent({
        op: "move",
        source: `dav:${mount}`,
        bucketName: bucket.name,
        path: moved ? moved.path : destFull,
        version: moved ? `${moved.id}:${moved.updatedAt}` : Date.now(),
        previousPath,
        fileId: node.file.id,
        userId: user.id,
      });
    }
    setResponseStatus(event, dest.kind === "missing" ? 201 : 204);
    return "";
  }

  // PROPPATCH/LOCK/UNLOCK are not implemented: fall through to 405 instead of
  // pretending to succeed, and they are not advertised in Allow/DAV headers.
  throw createError({ status: 405, message: "Method Not Allowed" });
}
