import { filePreview, TEXT_PREVIEW_LIMIT } from "../../../../shared/utils/file-preview";
import { verifyBucket } from "~~/server/utils/permission";
import { getDriver } from "~~/server/storage/drivers";
import { serveObject } from "~~/server/storage/drivers/serve";

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

function disposition(mode: "inline" | "attachment", name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const { id } = getRouterParams(event);
  const item = id && await getFolder(id);
  if (!item || item.bucketName !== bucket.name || item.type === "folder" || item.deletedAt) {
    throw createError({ status: 404, message: "File not found" });
  }

  setHeader(event, "Cache-Control", "no-store");
  setHeader(event, "X-Content-Type-Options", "nosniff");
  const driver = getDriver(item.storageId || "primary");
  const path = item.objectPath;
  const headOnly = event.method === "HEAD";

  if (getQuery(event).inline !== "1") {
    if (headOnly && !await driver.head(path, { legacyRead: true })) throw createError({ status: 404, message: "File not found" });
    if (headOnly) return;
    const body = await serveObject(event, driver, path, { downloadName: item.name });
    setHeader(event, "Content-Disposition", disposition("attachment", item.name));
    return body;
  }

  const indexed = filePreview(item);
  if (!indexed.kind) {
    throw createError({ status: indexed.tooLarge ? 413 : 415, message: "Preview unavailable" });
  }

  const meta = await driver.head(path, { legacyRead: true });
  if (!meta) throw createError({ status: 404, message: "File not found" });
  const stored = filePreview({ ...item, contentType: meta.contentType || item.contentType, size: meta.size });
  if (!stored.kind || stored.contentType !== indexed.contentType) {
    throw createError({ status: stored.tooLarge ? 413 : 415, message: "Preview unavailable" });
  }

  setHeader(event, "Content-Type", stored.contentType);
  setHeader(event, "Content-Disposition", disposition("inline", item.name));
  if (stored.contentType === "image/svg+xml") {
    setHeader(event, "Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
  }

  const supportsRange = driver.caps.range && stored.kind !== "text";
  if (supportsRange) setHeader(event, "Accept-Ranges", "bytes");
  const requested = supportsRange && !headOnly ? getHeader(event, "range") : undefined;
  const range = requested ? byteRange(requested, meta.size) : undefined;
  if (requested && !range) {
    setHeader(event, "Content-Range", `bytes */${meta.size}`);
    throw createError({ status: 416, message: "Range not satisfiable" });
  }

  if (headOnly) {
    setHeader(event, "Content-Length", String(meta.size));
    return;
  }
  const object = await driver.get(path, { range, legacyRead: true });
  if (!object) throw createError({ status: 404, message: "File not found" });
  if (stored.kind === "text" && object.meta.size > TEXT_PREVIEW_LIMIT) {
    await object.body.cancel();
    throw createError({ status: 413, message: "Preview unavailable" });
  }
  if (range) {
    setResponseStatus(event, 206);
    setHeader(event, "Content-Range", `bytes ${range.start}-${range.end}/${meta.size}`);
    setHeader(event, "Content-Length", String(range.end - range.start + 1));
  } else {
    setHeader(event, "Content-Length", String(object.meta.size));
  }
  return object.body;
});
