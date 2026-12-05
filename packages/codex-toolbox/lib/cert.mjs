import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DER_FILE, MARKER_FILE, PEM_FILE, ensureBundle, readBundle, writeMarker, LEGACY_THUMBPRINT } from "./tls-bundle.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COMPAT = path.join(HERE, "..", "compat");
const LEGACY_FILES = [
  "default-tls.json",
  "tls.json",
  "localhost-cert.cer",
  "localhost-cert.pem",
  ".cert-installed",
  ".launch-env-ok"
].map((name) => path.join(COMPAT, name));

function regDelete(store, thumbprint) {
  return new Promise((resolve) => {
    execFile("reg.exe", ["delete", "HKCU\\Software\\Microsoft\\SystemCertificates\\" + store + "\\" + thumbprint, "/f"], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 10000
    }, (error) => resolve(!error));
  });
}

function certutil(args) {
  return new Promise((resolve) => {
    execFile("certutil.exe", args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 120000
    }, (error, stdout, stderr) => resolve({
      ok: !error,
      stdout: String(stdout || ""),
      stderr: String(stderr || ""),
      code: error ? (error.code || "") : ""
    }));
  });
}

function certTrusted(thumbprint) {
  return new Promise((resolve) => {
    execFile("reg.exe", ["query", "HKCU\\Software\\Microsoft\\SystemCertificates\\Root\\Certificates\\" + thumbprint], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 10000
    }, (error) => resolve(!error));
  });
}

function firstLines(text) {
  return String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 3).join(" / ");
}

function removeLegacyFiles() {
  for (const file of LEGACY_FILES) {
    try { fs.unlinkSync(file); } catch {}
  }
}

export async function ensureCertificate() {
  ensureBundle();
  if (!fs.existsSync(DER_FILE)) throw new Error("certificate file missing: " + DER_FILE);
  await regDelete("Root", LEGACY_THUMBPRINT);
  await regDelete("My", LEGACY_THUMBPRINT);
  removeLegacyFiles();
  const bundle = readBundle();
  if (bundle && !(await certTrusted(bundle.thumbprint))) {
    const result = await certutil(["-f", "-user", "-addstore", "Root", DER_FILE]);
    if (!result.ok) {
      throw new Error("certutil -addstore failed: "
        + (firstLines(result.stderr) || firstLines(result.stdout) || result.code)
        + "（Windows 会弹「安全警告」确认框，要点「是」；点「否」或超时都会让开启失败）");
    }
  }
  writeMarker();
  return fs.existsSync(MARKER_FILE) && fs.existsSync(DER_FILE);
}

export async function revokeCertificate() {
  const bundle = readBundle();
  if (bundle) {
    await regDelete("Root", bundle.thumbprint);
    await regDelete("My", bundle.thumbprint);
  }
  await regDelete("Root", LEGACY_THUMBPRINT);
  await regDelete("My", LEGACY_THUMBPRINT);
  // 只撤销信任 + 清掉「已安装」标记，保留密钥/证书文件（tls.json / .pem / .cer）：
  // 重新开启时 ensureBundle 直接复用，不必每次用 openssl 重新生成（省约 1.5 秒），
  // 只补一次 certutil 信任即可；证书不再受信任，留着文件不会带来信任风险。
  try { fs.unlinkSync(MARKER_FILE); } catch {}
  removeLegacyFiles();
  return true;
}

export function certificateStatus() {
  const bundle = readBundle();
  return {
    installed: Boolean(bundle) && fs.existsSync(MARKER_FILE) && fs.existsSync(DER_FILE),
    thumbprint: bundle ? bundle.thumbprint : null,
    pem: PEM_FILE
  };
}
