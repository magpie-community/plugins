import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadRuntimeEnv } from "./config.ts";

export const MEDIA_TTL_MS = 60 * 60 * 1000;
export const MEDIA_DISK_CAP_BYTES = 256 * 1024 * 1024;

export const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  pdf: "application/pdf",
  txt: "text/plain",
  json: "application/json",
  md: "text/markdown",
};

const EXT_BY_MIME: Record<string, string> = Object.fromEntries(
  Object.entries(MIME_BY_EXT).map(([ext, mime]) => [mime, ext]),
);

export interface StoredMedia {
  id: string;
  filename: string;
  url: string;
  bytes: number;
  mimeType: string;
  path: string;
}

interface MetaEntry {
  id: string;
  ext: string;
  mimeType: string;
  bytes: number;
  createdAt: number;
  expiresAt: number;
}

function filesDir(dataDir: string): string {
  return path.join(dataDir, "files");
}

function ensureFilesDir(dataDir: string): string {
  const dir = filesDir(dataDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}
  return dir;
}

function loadOrCreateSecret(dataDir: string): Buffer {
  const file = path.join(dataDir, "media-secret");
  try {
    const raw = fs.readFileSync(file, "utf8").trim();
    if (raw.length >= 32) {
      return Buffer.from(raw, "hex");
    }
  } catch {}
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const secret = crypto.randomBytes(32);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, secret.toString("hex"), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  return secret;
}

let cachedSecret: { dataDir: string; secret: Buffer } | null = null;

function mediaSecret(dataDir: string): Buffer {
  if (cachedSecret && cachedSecret.dataDir === dataDir) return cachedSecret.secret;
  const secret = loadOrCreateSecret(dataDir);
  cachedSecret = { dataDir, secret };
  return secret;
}

export function signMediaToken(id: string, ext: string, expiresAt: number, dataDir: string): string {
  const payload = `${id}.${ext}.${expiresAt}`;
  return crypto.createHmac("sha256", mediaSecret(dataDir)).update(payload).digest("base64url");
}

function metaPath(dir: string): string {
  return path.join(dir, "index.json");
}

function loadMeta(dir: string): MetaEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(metaPath(dir), "utf8"));
    if (Array.isArray(raw)) return raw.filter((e) => e && typeof e.id === "string");
  } catch {}
  return [];
}

function saveMeta(dir: string, entries: MetaEntry[]): void {
  const tmp = `${metaPath(dir)}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(entries), { mode: 0o600 });
  fs.renameSync(tmp, metaPath(dir));
}

function extForMime(mimeType: string): string | null {
  return EXT_BY_MIME[mimeType] || null;
}

function enforceCap(dir: string, entries: MetaEntry[], capBytes: number): MetaEntry[] {
  let total = entries.reduce((acc, e) => acc + e.bytes, 0);
  const now = Date.now();
  const sorted = [...entries].sort((a, b) => a.createdAt - b.createdAt);
  const keep: MetaEntry[] = [];
  for (const e of sorted) {
    const expired = e.expiresAt <= now;
    if (expired || total > capBytes) {
      total -= e.bytes;
      try {
        fs.unlinkSync(path.join(dir, `${e.id}.${e.ext}`));
      } catch {}
    } else {
      keep.push(e);
    }
  }
  return keep;
}

export function evictExpiredMedia(dataDir = loadRuntimeEnv().dataDir): void {
  const dir = ensureFilesDir(dataDir);
  const entries = enforceCap(dir, loadMeta(dir), MEDIA_DISK_CAP_BYTES);
  saveMeta(dir, entries);
}

export function storeBuffer(
  buf: Buffer,
  mimeType: string,
  ext?: string,
  dataDir = loadRuntimeEnv().dataDir,
  publicUrl = loadRuntimeEnv().publicUrl,
): StoredMedia {
  if (!extForMime(mimeType) && !ext) {
    throw new Error(`Unsupported MIME type: ${mimeType}`);
  }
  const useExt = (ext || extForMime(mimeType) || "bin").replace(/[^a-z0-9]/gi, "").toLowerCase() || "bin";
  const dir = ensureFilesDir(dataDir);
  evictExpiredMedia(dataDir);
  const id = crypto.randomBytes(12).toString("base64url");
  const filename = `${id}.${useExt}`;
  const filePath = path.join(dir, filename);
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  const now = Date.now();
  const entry: MetaEntry = {
    id,
    ext: useExt,
    mimeType,
    bytes: buf.byteLength,
    createdAt: now,
    expiresAt: now + MEDIA_TTL_MS,
  };
  let entries = loadMeta(dir);
  entries.push(entry);
  entries = enforceCap(dir, entries, MEDIA_DISK_CAP_BYTES);
  saveMeta(dir, entries);
  const sig = signMediaToken(id, useExt, entry.expiresAt, dataDir);
  return {
    id,
    filename,
    url: `${publicUrl}/files/${filename}?sig=${encodeURIComponent(sig)}&exp=${entry.expiresAt}`,
    bytes: buf.byteLength,
    mimeType,
    path: filePath,
  };
}

export function storeFile(
  srcPath: string,
  mimeType?: string,
  dataDir = loadRuntimeEnv().dataDir,
  publicUrl = loadRuntimeEnv().publicUrl,
): StoredMedia {
  const buf = fs.readFileSync(srcPath);
  let mime = mimeType;
  if (!mime) {
    const ext = path.extname(srcPath).slice(1).toLowerCase();
    mime = MIME_BY_EXT[ext] || "application/octet-stream";
  }
  return storeBuffer(buf, mime, undefined, dataDir, publicUrl);
}

export function contentDispositionFor(mimeType: string): "inline" | "attachment" {
  if (
    mimeType.startsWith("image/") ||
    mimeType.startsWith("audio/") ||
    mimeType.startsWith("video/") ||
    mimeType === "application/pdf"
  ) {
    return "inline";
  }
  return "attachment";
}

function timingSafeSigEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function serveFile(
  pathname: string,
  searchParams: URLSearchParams,
  dataDir = loadRuntimeEnv().dataDir,
): Response {
  const m = pathname.match(/^\/files\/([A-Za-z0-9_\-]{8,32})\.([a-z0-9]{1,8})$/);
  if (!m) return new Response("Not Found", { status: 404 });
  const [, id, ext] = m;
  const sig = searchParams.get("sig") || "";
  const exp = Number(searchParams.get("exp") || "0");
  if (!sig || !Number.isFinite(exp) || exp <= 0) {
    return new Response("Forbidden", { status: 403 });
  }
  if (Date.now() > exp) {
    return new Response("Gone", { status: 410 });
  }
  const expected = signMediaToken(id, ext, exp, dataDir);
  if (!timingSafeSigEqual(sig, expected)) {
    return new Response("Forbidden", { status: 403 });
  }
  const dir = filesDir(dataDir);
  const entries = loadMeta(dir);
  const entry = entries.find((e) => e.id === id && e.ext === ext);
  if (!entry) return new Response("Not Found", { status: 404 });
  const filePath = path.join(dir, `${id}.${ext}`);
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(filePath);
  } catch {
    return new Response("Not Found", { status: 404 });
  }
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": entry.mimeType,
      "Content-Length": String(bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
      // LAN images/audio must render inside the sandboxed magpie iframe whose
      // opaque origin makes even same-host fetches cross-origin.
      "Access-Control-Allow-Origin": "*",
      "Content-Disposition": `${contentDispositionFor(entry.mimeType)}; filename="${entry.id}.${entry.ext}"`,
    },
  });
}
