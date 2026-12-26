const max32 = 0xffffffff;
const flags = 0x808; // UTF-8 and trailing data descriptor
const encoder = new TextEncoder();
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});

// ZIP records consist of little-endian fields. Numbers are uint16 by default.
function field(value: number, width = 4) {
  const bytes = new Uint8Array(width);
  const view = new DataView(bytes.buffer);
  if (width === 8) view.setBigUint64(0, BigInt(value), true);
  else if (width === 4) view.setUint32(0, value, true);
  else view.setUint16(0, value, true);
  return bytes;
}

function record(...parts: (number | Uint8Array)[]) {
  const fields = parts.map(p => typeof p === "number" ? field(p, 2) : p);
  const bytes = new Uint8Array(fields.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of fields) {
    bytes.set(p, offset);
    offset += p.length;
  }
  return bytes;
}

export function zipEntryHeader(name: Uint8Array, size: number, offset: number, crc?: number) {
  const central = crc !== undefined;
  const big = size >= max32;
  const far = central && offset >= max32;
  const extra = [
    ...(big ? [field(size, 8), field(size, 8)] : []),
    ...(far ? [field(offset, 8)] : []),
  ];
  const extension = extra.length ? record(1, extra.length * 8, ...extra) : new Uint8Array();
  const length = field(big ? max32 : central ? size : 0);
  const version = big || far ? 45 : 20;
  return record(
    ...(central ? [field(0x02014b50), version] : [field(0x04034b50)]),
    version, flags, 0, 0, 33, field(crc ?? 0), length, length, name.length, extension.length,
    ...(central ? [0, 0, 0, field(0), field(far ? max32 : offset)] : []),
    name, extension
  );
}

export function zipEnd(count: number, start: number, length: number) {
  const end = start + length;
  const wide = count >= 65535 || end + 22 >= max32;
  const n = Math.min(count, 65535);
  return record(
    ...(wide ? [
      field(0x06064b50), field(44, 8), 45, 45, field(0), field(0),
      field(count, 8), field(count, 8), field(length, 8), field(start, 8),
      field(0x07064b50), field(0), field(end, 8), field(1),
    ] : []),
    field(0x06054b50), 0, 0, n, n, field(Math.min(length, max32)), field(Math.min(start, max32)), 0
  );
}

function clean(path: string) {
  return path.replaceAll("\\", "/").split("/").map(part =>
    Array.from(part, c => c.charCodeAt(0) < 32 || /[:*?"<>|]/.test(c) ? "_" : c)
      .join("").trim().replace(/[. ]+$/, "")
  ).filter(Boolean).join("/") || "_";
}

export interface ZipSink {
  write(bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  truncate(size: number): Promise<void>;
}

export class DownloadZip {
  private sink: ZipSink;
  private offset = 0;
  private directory: Uint8Array<ArrayBuffer>[] = [];
  private used = new Map<string, number>();

  constructor(sink: ZipSink) {
    this.sink = sink;
  }

  private async write(bytes: Uint8Array<ArrayBuffer>) {
    await this.sink.write(bytes);
    this.offset += bytes.length;
  }

  async add(path: string, size: number, body: ReadableStream<Uint8Array<ArrayBuffer>>) {
    const base = clean(path);
    let unique = base;
    let suffix = this.used.get(base) ?? 0;
    const dot = base.lastIndexOf(".");
    const split = dot > base.lastIndexOf("/") + 1 ? dot : base.length;
    while (this.used.has(unique)) {
      unique = base.slice(0, split) + " (" + (++suffix) + ")" + base.slice(split);
    }
    const name = encoder.encode(unique);
    if (name.length > 65535 || !Number.isSafeInteger(size) || size < 0) {
      await body.cancel();
      return false;
    }
    const start = this.offset;
    const reader = body.getReader();
    let crc = max32;
    let received = 0;
    try {
      await this.write(zipEntryHeader(name, size, start));
      while (true) {
        // Only a source failure is recoverable. Disk errors must abort the archive.
        const chunk = await reader.read().catch(() => null);
        if (!chunk || chunk.done || received + chunk.value.length > size) {
          if (chunk?.done && received === size) break;
          await this.sink.truncate(start);
          this.offset = start;
          return false;
        }
        const bytes = chunk.value;
        for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
        await this.write(bytes);
        received += bytes.length;
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    crc ^= max32;
    const length = field(size, size >= max32 ? 8 : 4);
    await this.write(record(field(0x08074b50), field(crc), length, length));
    this.directory.push(zipEntryHeader(name, size, start, crc));
    this.used.set(base, suffix);
    this.used.set(unique, 0);
    return true;
  }

  async finish() {
    const start = this.offset;
    for (const entry of this.directory) await this.write(entry);
    await this.write(zipEnd(this.directory.length, start, this.offset - start));
  }
}
