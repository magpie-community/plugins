import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const DIR = path.join(os.homedir(), ".config", "magpie");
export const TLS_FILE = path.join(DIR, "codex-toolbox-tls.json");
export const PEM_FILE = path.join(DIR, "codex-toolbox-localhost-cert.pem");
export const DER_FILE = path.join(DIR, "codex-toolbox-localhost-cert.cer");
export const MARKER_FILE = path.join(DIR, "codex-toolbox-cert-installed");
export const LEGACY_THUMBPRINT = "B60CDF7FB300C3F4F50999910B1F538FDC685BA8";

const OPENSSL_CANDIDATES = [
  "openssl",
  "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
  "C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe"
];

let opensslPath = null;

function openssl() {
  if (opensslPath) return opensslPath;
  for (const candidate of OPENSSL_CANDIDATES) {
    try {
      execFileSync(candidate, ["version"], { stdio: "ignore", windowsHide: true, timeout: 5000 });
      opensslPath = candidate;
      return candidate;
    } catch {}
  }
  throw new Error("openssl executable missing");
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  fs.writeFileSync(temp, data);
  fs.renameSync(temp, file);
}

export function readBundle() {
  try {
    const value = JSON.parse(fs.readFileSync(TLS_FILE, "utf8"));
    if (!value || typeof value.key !== "string" || typeof value.cert !== "string" || typeof value.thumbprint !== "string") return null;
    const x = new crypto.X509Certificate(value.cert);
    if (Date.parse(x.validTo) <= Date.now()) return null;
    return { ...value, der: Buffer.from(value.der || x.raw.toString("base64"), "base64") };
  } catch {
    return null;
  }
}

export function ensureBundle() {
  const existing = readBundle();
  if (existing) return existing;
  const tmpRoot = process.env.TEMP || process.env.TMP || "C:\\Windows\\Temp";
  const work = fs.mkdtempSync(path.join(tmpRoot, "codex-toolbox-tls-"));
  try {
    const keyFile = path.join(work, "key.pem");
    const certFile = path.join(work, "cert.pem");
    execFileSync(openssl(), [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyFile, "-out", certFile, "-days", "365",
      "-subj", "/CN=localhost",
      "-addext", "basicConstraints=critical,CA:FALSE",
      "-addext", "keyUsage=critical,digitalSignature,keyEncipherment",
      "-addext", "extendedKeyUsage=serverAuth",
      "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"
    ], { stdio: "ignore", windowsHide: true, timeout: 30000 });
    const key = fs.readFileSync(keyFile, "utf8");
    const cert = fs.readFileSync(certFile, "utf8");
    const x = new crypto.X509Certificate(cert);
    const thumbprint = crypto.createHash("sha1").update(x.raw).digest("hex").toUpperCase();
    const bundle = {
      thumbprint,
      key,
      cert,
      der: x.raw.toString("base64"),
      createdAt: new Date().toISOString()
    };
    atomicWrite(TLS_FILE, JSON.stringify(bundle, null, 2) + "\n");
    atomicWrite(PEM_FILE, cert);
    atomicWrite(DER_FILE, x.raw);
    return { ...bundle, der: x.raw };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export function writeMarker() {
  atomicWrite(MARKER_FILE, "installed");
}

export function removeBundle() {
  for (const file of [TLS_FILE, PEM_FILE, DER_FILE, MARKER_FILE]) {
    try { fs.unlinkSync(file); } catch {}
  }
}
