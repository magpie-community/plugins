import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { appendDiagnostics } from "./diagnostics.mjs";

const queues = new Map();

export function stateDirectory(option = "") {
  const custom = option || process.env.MAGPIE_CALL_COMPACT_STATE_DIR;
  if (custom) return resolve(custom.replace(/^~(?=[/\\]|$)/, homedir()));
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, "magpie-call-compact");
  }
  return join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "magpie-call-compact");
}

async function read(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

// The Bun host can run hooks for several sessions concurrently. Serialize writes
// for each session, while unrelated sessions remain independent.
export async function updateSession(directory, key, change) {
  const path = join(directory, `${key}.json`);
  const previous = queues.get(path) || Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const current = await read(path);
    const previousEvents = new Set(current?.events || []);
    const value = await change(current);
    if (value == null) return null;
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    await rename(temporary, path);
    await appendDiagnostics(directory, value, (value.events || []).filter(entry => !previousEvents.has(entry))).catch(error => {
      console.error(`[call-compact] Diagnostic log write failed (${error.code || error.name})`);
    });
    return value;
  });
  queues.set(path, operation);
  try { return await operation; }
  finally { if (queues.get(path) === operation) queues.delete(path); }
}

export async function listSessions(directory) {
  let files;
  try { files = await readdir(directory); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const values = await Promise.all(files.filter(file => /^[a-f0-9]{64}\.json$/.test(file)).map(async file => {
    const value = await read(join(directory, file));
    return value ? { key: file.slice(0, -5), ...value } : null;
  }));
  return values.filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
