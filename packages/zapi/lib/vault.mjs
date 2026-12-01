import { mkdir, readFile, rename, writeFile, stat, unlink, rmdir } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

// The command is constant. Credential material travels on stdin, never argv.
function dpapi(value, unprotect = false) {
  const operation = unprotect ? "Unprotect" : "Protect";
  const code = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$v=[Convert]::FromBase64String([Console]::In.ReadToEnd());$b=[Security.Cryptography.ProtectedData]::${operation}($v,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($b))`;
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(code, "utf16le").toString("base64")], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Windows 凭据加密超时")); }, 15000);
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.resume();
    child.once("error", () => { clearTimeout(timer); reject(new Error("无法启动 Windows 凭据加密")); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code !== 0 || !output.trim()) return reject(new Error("无法读取此 Windows 用户的 Z-API 凭据，请重新登录"));
      resolve(Buffer.from(output.trim(), "base64"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(Buffer.from(value).toString("base64"));
  });
}

export class Vault {
  constructor(directory) {
    this.directory = path.join(directory, "zapi-connector");
    this.cache = new Map();
    this.writes = new Map();
  }
  file(ref) {
    if (!/^[a-f0-9]{32}$/.test(ref ?? "")) throw new Error("Z-API 本地凭据引用无效，请重新登录");
    return path.join(this.directory, `${ref}.vault`);
  }
  ref(userId) { return createHash("sha256").update(`zapi:${userId}`).digest("hex").slice(0, 32); }
  async withLock(ref, action, signal) {
    const lock = `${this.file(ref)}.lock`;
    const started = Date.now();
    for (;;) {
      signal?.throwIfAborted();
      try { await mkdir(lock, { mode: 0o700 }); break; }
      catch (error) {
        if (error.code !== "EEXIST") throw new Error("无法锁定 Z-API 凭据");
        const info = await stat(lock).catch(() => null);
        if (info && Date.now() - info.mtimeMs > 120000) await rmdir(lock).catch(() => {});
        if (Date.now() - started > 35000) throw new Error("Z-API 账号正在续期，请稍后重试");
        await delay(100, undefined, { signal });
      }
    }
    try { return await action(); }
    finally { await rmdir(lock).catch(() => {}); }
  }
  async get(ref) {
    const file = this.file(ref);
    const modified = (await stat(file).catch(() => null))?.mtimeMs;
    if (!modified) throw new Error("找不到此账号的本地 Z-API 凭据，请重新登录");
    const cached = this.cache.get(ref);
    if (cached?.modified === modified) return structuredClone(cached.value);
    const envelope = JSON.parse(await readFile(file, "utf8"));
    let bytes = Buffer.from(envelope.data, "base64");
    if (envelope.format === "dpapi-current-user") {
      if (process.platform !== "win32") throw new Error("该凭据只可由原 Windows 用户解密，请在本机重新登录");
      bytes = await dpapi(bytes, true);
    } else if (envelope.format !== "owner-only" || process.platform === "win32") {
      throw new Error("凭据文件格式不受支持");
    }
    const value = JSON.parse(bytes.toString("utf8"));
    bytes.fill(0);
    this.cache.set(ref, { modified, value });
    return structuredClone(value);
  }
  async put(ref, value) {
    // Serialise writes to prevent an old refresh response replacing a newer one.
    const previous = this.writes.get(ref) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const bytes = Buffer.from(JSON.stringify(value));
      let data;
      try { data = process.platform === "win32" ? await dpapi(bytes) : bytes; }
      finally { if (process.platform === "win32") bytes.fill(0); }
      const file = this.file(ref), temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, format: process.platform === "win32" ? "dpapi-current-user" : "owner-only", data: data.toString("base64") }), { mode: 0o600 });
        await rename(temporary, file);
        this.cache.set(ref, { modified: (await stat(file)).mtimeMs, value: structuredClone(value) });
      } finally {
        await unlink(temporary).catch(() => {});
        data.fill(0);
      }
      return value;
    });
    this.writes.set(ref, task);
    try { return await task; }
    finally { if (this.writes.get(ref) === task) this.writes.delete(ref); }
  }
}

export class MemoryVault {
  constructor() { this.values = new Map(); this.locks = new Map(); }
  ref(id) { return createHash("sha256").update(String(id)).digest("hex").slice(0, 32); }
  async get(ref) { if (!this.values.has(ref)) throw new Error("missing credentials"); return structuredClone(this.values.get(ref)); }
  async put(ref, value) { this.values.set(ref, structuredClone(value)); return value; }
  async withLock(ref, action) {
    const previous = this.locks.get(ref) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(action);
    this.locks.set(ref, current);
    try { return await current; }
    finally { if (this.locks.get(ref) === current) this.locks.delete(ref); }
  }
}
