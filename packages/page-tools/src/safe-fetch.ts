import dns from "node:dns/promises";
import net from "node:net";

export interface LookupAddress {
  address: string;
  family?: number;
}

export type LookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<LookupAddress[]>;

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

function parseIPv4(raw: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) return null;
  const nums = m.slice(1).map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

export function isPrivateIPv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function parseIPv6(raw: string): number[] | null {
  let s = raw.trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zoneIdx = s.indexOf("%");
  if (zoneIdx >= 0) s = s.slice(0, zoneIdx);
  if (!s.includes(":")) return null;

  // Handle embedded IPv4 tail such as ::ffff:127.0.0.1
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const parts = s.split("::");
  if (parts.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };

  if (parts.length === 1) {
    const groups = parseGroups(parts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(parts[0]);
  const right = parseGroups(parts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateIPv6Groups(g: number[]): boolean {
  const allZeroExceptLast = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  // :: (unspecified), ::1 (loopback), ::/96 (deprecated IPv4-compatible)
  if (allZeroExceptLast) return true;
  // ::ffff:0:0/96 (IPv4-mapped IPv6, both ::ffff:127.0.0.1 and ::ffff:7f00:1)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isPrivateIPv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
  }
  // 64:ff9b::/96 (well-known NAT64) -> check embedded IPv4
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isPrivateIPv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
  }
  // 64:ff9b:1::/48 (local-use NAT64)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true;
  // 100::/64 (discard-only)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // 2001:0::/32 (Teredo) and 2001:db8::/32 (documentation)
  if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0db8)) return true;
  // 2002::/16 (6to4) -> check embedded IPv4 in g[1], g[2]
  if (g[0] === 0x2002) {
    return isPrivateIPv4Octets(g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff);
  }
  // fc00::/7 (ULA)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (link-local) and fec0::/10 (deprecated site-local)
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (multicast)
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

export function isPrivateIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0];
  const v4 = parseIPv4(cleaned);
  if (v4) return isPrivateIPv4Octets(v4[0], v4[1], v4[2], v4[3]);
  const v6 = parseIPv6(cleaned);
  if (v6) return isPrivateIPv6Groups(v6);
  return true; // Unparseable IP literal is treated conservatively as non-public.
}

export function isPrivateHostname(rawHostname: string): boolean {
  const h = rawHostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!h) return true;
  const unbracketed = h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
  const withoutZone = unbracketed.split("%")[0];
  if (
    withoutZone === "localhost" ||
    withoutZone.endsWith(".localhost") ||
    withoutZone.endsWith(".local") ||
    withoutZone.endsWith(".internal") ||
    withoutZone.endsWith(".home.arpa") ||
    withoutZone === "metadata.google.internal" ||
    withoutZone === "metadata.goog"
  ) {
    return true;
  }
  if (net.isIP(withoutZone) !== 0 || withoutZone.includes(":")) {
    return isPrivateIp(withoutZone);
  }
  return false;
}

const defaultLookup: LookupFn = (hostname, opts) => dns.lookup(hostname, opts);

export async function assertPublicUrl(
  rawUrl: string,
  lookupFn: LookupFn = defaultLookup,
): Promise<URL> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error("invalid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`URL scheme not allowed: ${u.protocol}`);
  }
  if (isPrivateHostname(u.hostname)) {
    throw new Error(`URL host not allowed: ${u.hostname}`);
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").split("%")[0];
  if (net.isIP(host) === 0) {
    let resolved: LookupAddress[];
    try {
      resolved = await lookupFn(host, { all: true, verbatim: true });
    } catch {
      throw new Error(`failed to resolve host: ${u.hostname}`);
    }
    if (!Array.isArray(resolved) || resolved.length === 0) {
      throw new Error(`failed to resolve host: ${u.hostname}`);
    }
    for (const entry of resolved) {
      if (isPrivateIp(entry.address)) {
        throw new Error(`URL host resolves to private address: ${u.hostname}`);
      }
    }
  }
  return u;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  lookupFn?: LookupFn;
  fetchFn?: FetchFn;
  // Exact origin explicitly allowed to be private/loopback (e.g. the local
  // Magpie gateway). Every other private address stays blocked, per hop.
  allowOrigin?: string;
}

export async function safeFetchPublic(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxRedirects = opts.maxRedirects ?? 5;
  const lookupFn = opts.lookupFn ?? defaultLookup;
  const fetchFn: FetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));
  const deadline = Date.now() + timeoutMs;

  let currentUrl = rawUrl;
  let headers: Record<string, string> = { ...(opts.headers || {}) };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let preParsed: URL;
    try {
      preParsed = new URL(currentUrl);
    } catch {
      throw new Error("invalid URL");
    }
    const exempt = Boolean(opts.allowOrigin) && preParsed.origin === opts.allowOrigin;
    const parsed = exempt ? preParsed : await assertPublicUrl(currentUrl, lookupFn);
    const remaining = Math.max(1, deadline - Date.now());
    const res = await fetchFn(currentUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(remaining),
    });

    if (REDIRECT_STATUSES.has(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error(`HTTP ${res.status} redirect missing Location header`);
      if (hop === maxRedirects) throw new Error(`too many redirects (>${maxRedirects})`);
      const next = new URL(loc, parsed);
      if (next.origin !== parsed.origin) {
        const cleaned: Record<string, string> = {};
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() !== "authorization" && k.toLowerCase() !== "cookie") {
            cleaned[k] = v;
          }
        }
        headers = cleaned;
      }
      currentUrl = next.toString();
      continue;
    }

    return res;
  }

  throw new Error(`too many redirects (>${maxRedirects})`);
}

/**
 * Read a response body with a hard size cap: rejects when Content-Length
 * already exceeds the limit, and stops reading a streamed body past it.
 */
export async function readBodyWithCap(res: Response, capBytes: number): Promise<Buffer> {
  const len = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(len) && len > capBytes) {
    throw new Error(`response body too large (${len} bytes > ${capBytes})`);
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > capBytes) throw new Error(`response body too large (> ${capBytes} bytes)`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > capBytes) {
        try {
          await reader.cancel();
        } catch {}
        throw new Error(`response body too large (> ${capBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}
