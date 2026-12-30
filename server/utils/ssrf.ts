// Outbound-request guard for external storage endpoints.
// Blocks private/loopback/link-local/metadata targets (SSRF), resolves
// hostnames before connecting (basic DNS-rebinding mitigation) and refuses
// cross-origin redirects so credentials are never forwarded elsewhere.

export type LookupFn = (host: string) => Promise<string[]>;

const BLOCKED_NAME_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

function isIpv4Literal(host: string) {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
}

function isIpv6Literal(host: string) {
  const bare = host.replace(/^\[|\]$/g, "");
  return bare.includes(":");
}

function parseIpv4(ip: string): number[] | null {
  if (!isIpv4Literal(ip)) return null;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

export function isPrivateIp(ip: string): boolean {
  const v4 = parseIpv4(ip);
  if (v4) {
    const [a, b] = v4;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10/8, 127/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    if (a === 169 && b === 254) return true; // cloud metadata (169.254.169.254)
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark 198.18/15
    return false;
  }
  const bare = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (bare === "::1" || bare === "::") return true;
  if (bare.startsWith("fe80:") || bare.startsWith("fe90:") || bare.startsWith("fea0:") || bare.startsWith("feb0:")) return true; // link-local
  if (/^f[cd][0-9a-f]{2}:/.test(bare)) return true; // unique local fc00::/7
  if (bare.startsWith("::ffff:")) {
    const mapped = bare.slice(7);
    if (isIpv4Literal(mapped)) return isPrivateIp(mapped);
    return true;
  }
  return false;
}

// The stricter policy also excludes special-use, test and multicast ranges.
function isNonPublicIp(ip: string) {
  if (isPrivateIp(ip)) return true;
  const v4 = parseIpv4(ip);
  if (v4) {
    const [a, b, c] = v4;
    return a >= 224 || (a === 192 && (
      (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)
    )) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  const literal = ip.replace(/^\[|\]$/g, "");
  if (!isIpv6Literal(literal)) return true;
  let bare: string;
  try {
    bare = new URL(`https://[${literal}]/`).hostname.slice(1, -1);
  } catch {
    return true;
  }
  return !/^[23][0-9a-f]{3}:/.test(bare)
    || /^(2001:(?:[01]?[0-9a-f]{1,2}|db8)?:|2002:|3fff:)/.test(bare);
}

function isBlockedHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost") return true;
  return BLOCKED_NAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

const DOH_ENDPOINTS = [
  "https://cloudflare-dns.com/dns-query",
  "https://dns.google/resolve",
  "https://dns.adguard-dns.com/resolve",
] as const;

export async function workerLookup(host: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  let lastError: unknown;
  for (const endpoint of DOH_ENDPOINTS) {
    try {
      const answers = await Promise.all([1, 28].map(async (type) => {
        const url = new URL(endpoint);
        url.search = new URLSearchParams({ name: host, type: String(type) }).toString();
        const response = await fetchImpl(url, {
          headers: { Accept: "application/dns-json" },
          redirect: "manual",
          signal: AbortSignal.timeout(5000),
        });
        if (response.status !== 200) {
          void response.body?.cancel().catch(() => {});
          throw new Error(`DNS lookup failed with HTTP ${response.status}`);
        }
        const result = await response.json() as { Status?: number; Answer?: { type?: number; data?: string }[] } | null;
        if (!result || result.Status !== 0) throw new Error("DNS lookup failed");
        return (Array.isArray(result.Answer) ? result.Answer : [])
          .filter((answer): answer is { type: number; data: string } => answer?.type === type && typeof answer.data === "string")
          .map(answer => answer.data);
      }));
      return answers.flat();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("DNS lookup failed");
}

async function defaultLookup(host: string): Promise<string[]> {
  if ("WebSocketPair" in globalThis || "__env__" in globalThis) return workerLookup(host);
  const dns = await import("node:dns/promises");
  const records = await dns.lookup(host, { all: true });
  return records.map(record => record.address);
}

export class UnsafeUrlError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

export type SafeUrlOptions = {
  allowHttp?: boolean;
  publicOnly?: boolean;
  lookup?: LookupFn;
};

function parseAndCheckBase(raw: string, opts: SafeUrlOptions): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("Invalid endpoint URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UnsafeUrlError("Endpoint must use http(s)");
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError("Endpoint must not embed credentials in the URL");
  }
  if (!opts.allowHttp && url.protocol !== "https:") {
    throw new UnsafeUrlError("Endpoint must use https");
  }
  const hostname = url.hostname;
  if (isBlockedHostname(hostname) || (opts.publicOnly && !hostname.includes(".") && !isIpv6Literal(hostname))) {
    throw new UnsafeUrlError(`Endpoint host is not allowed: ${hostname}`);
  }
  if (isIpv4Literal(hostname) || isIpv6Literal(hostname)) {
    if (isNonPublicIp(hostname)) {
      throw new UnsafeUrlError(`Endpoint resolves to a private or metadata address: ${hostname}`);
    }
  }
  return url;
}

// Synchronous check for constructor-time validation: covers scheme, embedded
// credentials, blocked names and literal IPs. Hostname resolution happens
// per-request in assertSafeUrl/safeFetch.
export function assertSafeUrlSync(raw: string, opts: SafeUrlOptions = {}): URL {
  return parseAndCheckBase(raw, opts);
}

export async function assertSafeUrl(raw: string, opts: SafeUrlOptions = {}): Promise<URL> {
  const url = parseAndCheckBase(raw, opts);
  const hostname = url.hostname;
  if (isIpv4Literal(hostname) || isIpv6Literal(hostname)) return url;
  const lookup = opts.lookup ?? defaultLookup;
  let addresses: string[];
  try {
    addresses = await lookup(hostname);
  } catch {
    throw new UnsafeUrlError(`DNS lookup failed for endpoint host ${hostname}`);
  }
  if (!addresses.length) throw new UnsafeUrlError(`No DNS addresses found for endpoint host ${hostname}`);
  for (const addr of addresses) {
    if (isNonPublicIp(addr)) {
      throw new UnsafeUrlError(`Endpoint host ${hostname} resolves to a private or reserved address (${addr})`);
    }
  }
  return url;
}

const MAX_REDIRECTS = 5;

function stripSensitiveHeaders(headers: RequestInit["headers"]): Headers {
  const out = new Headers(headers as HeadersInit | undefined);
  out.delete("authorization");
  out.delete("cookie");
  out.delete("x-amz-security-token");
  return out;
}

export type SafeFetchOptions = SafeUrlOptions & {
  maxRedirects?: number;
  // "deny": refuse cross-origin redirects (signed requests must not leak
  // signature query params). "strip": follow but drop credential headers.
  crossOrigin?: "deny" | "strip";
};

// fetch wrapper: validates the target, follows only same-origin redirects
// (re-validating each hop), and never forwards the request to another origin
// where Authorization headers could leak.
export async function safeFetch(
  fetchImpl: typeof fetch,
  raw: string | Request,
  init: RequestInit = {},
  opts: SafeFetchOptions = {}
): Promise<Response> {
  let url = await assertSafeUrl(typeof raw === "string" ? raw : raw.url, opts);
  if (typeof raw !== "string") {
    init = { ...init, method: init.method ?? raw.method, headers: init.headers ?? raw.headers };
  }
  let redirects = 0;
  while (true) {
    const req =
      typeof raw === "string"
        ? new Request(url.toString(), { ...init, redirect: "manual" })
        : new Request(raw, { ...init, redirect: "manual" });
    const res = await fetchImpl(req);
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) return res;
      const method = (init.method || "GET").toUpperCase();
      if (method !== "GET" && method !== "HEAD") return res;
      redirects += 1;
      if (redirects > (opts.maxRedirects ?? MAX_REDIRECTS)) {
        throw new UnsafeUrlError("Too many redirects");
      }
      const next = new URL(location, url);
      // Always re-validate the redirect target (SSRF via redirect).
      const safeNext = await assertSafeUrl(next.toString(), opts);
      if (next.origin !== url.origin) {
        if ((opts.crossOrigin ?? "deny") === "deny") {
          throw new UnsafeUrlError(`Cross-origin redirect blocked (${url.origin} -> ${next.origin})`);
        }
        // Cross-origin redirect: follow only without credentials so tokens
        // and basic-auth headers can never leak to another origin.
        init = { ...init, headers: stripSensitiveHeaders(init.headers) };
      }
      url = safeNext;
      raw = url.toString();
      continue;
    }
    return res;
  }
}
