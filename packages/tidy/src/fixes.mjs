// The writes scan() promised not to do.
//
// Three rules hold for every fix: it stays inside magpie's config directory,
// it leaves a copy of what it replaced, and it renames instead of deleting —
// a cleaner that eats a config is worse than the mess it found.

import { chmod, copyFile, lstat, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { configDir } from "./scan.mjs";

async function stamp() {
  // Milliseconds still collide when two fixes run in the same tick, and a
  // shared box would then look like one fix's output to the next reader.
  return new Date().toISOString().replace(/[-:.]/g, "") + Math.random().toString(36).slice(2, 6);
}

async function tidyDir(kind) {
  const dir = path.join(configDir(), ".tidy", kind, await stamp());
  await mkdir(dir, { recursive: true });
  return dir;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function writeJson(file, value) {
  const keep = await readFile(file, "utf8").catch(() => "");
  const mode = (await stat(file).catch(() => null))?.mode;
  if (keep) {
    const box = await tidyDir("backups");
    await copyFile(file, path.join(box, path.basename(file)));
  }
  const tmp = `${file}.tidy-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`);
  // A rewrite must not widen a 600 file to the umask's 644.
  if (mode) await chmod(tmp, mode & 0o777);
  await rename(tmp, file);
}

function inside(file) {
  const root = configDir();
  const abs = path.resolve(file);
  if (!abs.startsWith(`${root}${path.sep}`)) throw new Error(`${file} is outside ${root}`);
  return abs;
}

async function chmod600(list) {
  const changed = [];
  for (const entry of list) {
    const file = inside(entry.path || path.join(configDir(), entry.file));
    await chmod(file, 0o600);
    changed.push(path.basename(file));
  }
  return changed;
}

async function dropFallbacks() {
  const file = path.join(configDir(), "providers.json");
  const parsed = await readJson(file);
  const items = Array.isArray(parsed) ? parsed : parsed?.providers || [];
  const ids = new Set(items.map((p) => p.id));
  const dropped = [];
  for (const p of items) {
    if (!Array.isArray(p.fallback)) continue;
    const kept = p.fallback.filter((target) => ids.has(String(target).split("/")[0]));
    for (const target of p.fallback) if (!kept.includes(target)) dropped.push(`${p.id} → ${target}`);
    if (kept.length) p.fallback = kept;
    else if (p.fallback.length) delete p.fallback;
  }
  if (!dropped.length) return [];
  await writeJson(file, parsed);
  return dropped;
}

async function trashDir(name) {
  const from = path.join(configDir(), name);
  const info = await stat(from).catch(() => null);
  if (!info) return [];
  const box = await tidyDir("trash");
  await rename(from, path.join(box, name));
  return [`${name} → ${box}`];
}

// Nine .bak files are nine copies of a secret: keep the newest three.
async function trashBackups(keep = 3) {
  const dir = configDir();
  const { readdir } = await import("node:fs/promises");
  const names = (await readdir(dir)).filter((n) => n.includes(".bak"));
  const rows = [];
  for (const name of names) {
    const info = await stat(path.join(dir, name)).catch(() => null);
    if (info) rows.push({ name, mtime: info.mtimeMs });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  const doomed = rows.slice(keep);
  if (!doomed.length) return [];
  const box = await tidyDir("trash");
  for (const row of doomed) await rename(path.join(dir, row.name), path.join(box, row.name));
  return doomed.map((r) => r.name);
}

// Leftovers in node_modules: not loaded by anything, so moving them out is
// reversible and does not change what magpie runs.
async function trashPackages(items) {
  const root = path.join(configDir(), "plugins", "node_modules");
  const box = await tidyDir("trash");
  await mkdir(path.join(box, "packages"), { recursive: true });
  const moved = [];
  for (const item of items) {
    const target = String(item.label || "");
    if (!target || target.startsWith(".") || target.includes("..")) continue;
    const from = path.join(root, target);
    if (!from.startsWith(`${root}${path.sep}`)) continue;
    if (!(await stat(from).catch(() => null))) continue;
    await rename(from, path.join(box, "packages", target));
    moved.push(target);
  }
  return moved;
}

// Leftovers that live outside magpie's own folder: instruction-set files, pi
// packages, dangling links. Anything under the home directory is fair game —
// the .tidy box itself is not, or a fix would move its own output.
async function trashFiles(items) {
  const home = homedir();
  const box = path.join(await tidyDir("trash"), "files");
  await mkdir(box, { recursive: true });
  const moved = [];
  for (const item of items) {
    const from = path.resolve(String(item.path || ""));
    if (!from.startsWith(`${home}${path.sep}`)) continue;
    if (from.includes(`${path.sep}.tidy${path.sep}`)) continue;
    const info = await lstat(from).catch(() => null);
    if (!info) continue;
    let target = path.join(box, path.basename(from));
    for (let n = 1; await lstat(target).catch(() => null); n += 1) target = path.join(box, `${path.basename(from)}-${n}`);
    // rename() moves a symlink itself, so a dangling link goes without touching
    // whatever it once pointed at.
    await rename(from, target);
    moved.push(path.basename(from));
  }
  return moved;
}

export async function applyFix(kind, payload = {}) {
  switch (kind) {
    case "chmod":
      return { ok: true, changed: await chmod600(payload.items || []) };
    case "trash-packages":
      return { ok: true, changed: await trashPackages(payload.items || []) };
    case "drop-fallbacks":
      return { ok: true, changed: await dropFallbacks() };
    case "trash-dir":
      return { ok: true, changed: await trashDir(payload.name || "gateway-conversations") };
    case "trash-backups":
      return { ok: true, changed: await trashBackups(3) };
    case "trash-files":
      return { ok: true, changed: await trashFiles(payload.items || []) };
    case "copy":
      // Nothing to do on disk: the finding is fixed in magpie's own UI.
      return { ok: false, changed: [], message: { zh: "这条要在 magpie 的 MCP 列表里删。", en: "Remove this one in magpie's own MCP list." } };
    default:
      return { ok: false, changed: [], message: { zh: `不认识这个操作：${kind}`, en: `Unknown fix: ${kind}` } };
  }
}
