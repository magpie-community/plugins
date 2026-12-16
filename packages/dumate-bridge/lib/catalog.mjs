import { randomUUID } from "node:crypto";
import { readFileSync, statSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BridgeError, modelCatalog, modelEntry, validModelId } from "./dumate.mjs";

function snapshotPath(api, cacheDir) {
  const configHome = process.env.XDG_CONFIG_HOME || (process.platform === "win32" && process.env.APPDATA) || join(homedir(), ".config");
  const directory = cacheDir ?? join(configHome, "magpie", "dumate-bridge");
  return { directory, file: join(directory, `models-${api.identity}.json`) };
}

function readSnapshot(file) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 2 * 1024 * 1024) throw new Error("Invalid model snapshot size");
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  if (snapshot?.schema !== 1 || !Array.isArray(snapshot.ids) || !snapshot.ids.length || snapshot.ids.length > 1000) {
    throw new Error("Invalid model snapshot format");
  }
  const models = Object.create(null);
  for (const id of snapshot.ids) {
    if (!validModelId(id) || Object.hasOwn(models, id)) throw new Error("Invalid model snapshot ID");
    models[id] = modelEntry({ id });
  }
  return models;
}

function saveSnapshot(directory, file, models) {
  const payload = JSON.stringify({ schema: 1, ids: Object.keys(models) });
  try {
    if (JSON.stringify(JSON.parse(readFileSync(file, "utf8"))) === payload) return;
  } catch { /* A missing or damaged snapshot is replaced. */ }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, payload, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    try { unlinkSync(temp); } catch { /* The rename may already have moved it. */ }
  }
}

export async function cachedModelCatalog(api, { cacheDir } = {}) {
  const { directory, file } = snapshotPath(api, cacheDir);
  try {
    const models = await modelCatalog(api);
    try { saveSnapshot(directory, file, models); }
    catch { /* A read-only config directory must not hide live models. */ }
    return models;
  } catch (error) {
    if (error instanceof BridgeError && (error.status === 401 || error.status === 403)) throw error;
    try { return readSnapshot(file); }
    catch { throw error; }
  }
}
