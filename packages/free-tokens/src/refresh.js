// host 刷新逻辑（独立模块，便于单测；index.js 只导出 default，避免被 check.mjs 当插件调用）。
import fs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { fetchFreeTokens } from "./aihot.js";
import { configDir, readLocal } from "./inventory.js";
import { buildPayload } from "./classify.js";

function defaultDataPath() { return process.env.FREE_TOKENS_DATA_PATH || fileURLToPath(new URL("../page/data.js", import.meta.url)); }
function writeAtomic(file, text) { fs.mkdirSync(nodePath.dirname(file), { recursive: true }); const t = file + ".tmp"; fs.writeFileSync(t, text); fs.renameSync(t, file); }
// 上次读到的 AIHOT 数据放在 magpie 配置目录，而不是 npm 包目录里：包在插件升级/重装时会被整份替换，
// 放在包里的话“保留上次数据”会在每次更新后失效（2026-12-04 实测被重装冲掉）。
export function lastPath(dir) { return nodePath.join(dir, "free-tokens-last.json"); }
function readLast(file) {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return j && j.ft && Array.isArray(j.ft.deals) && j.ft.deals.length && typeof j.fetchedAt === "string" ? j : null; }
  catch { return null; }
}

export async function refresh(input, opts = {}) {
  const dir = (opts.configDir || configDir)(input);
  const local = (opts.readLocal || readLocal)(dir);
  const getFt = opts.fetchFreeTokens || fetchFreeTokens;
  const path = opts.dataPath || defaultDataPath();
  const last = opts.lastPath || lastPath(dir);
  let payload;
  try {
    const ft = await getFt();
    payload = buildPayload(ft, local);
    payload.meta.fetchedAt = payload.meta.generatedAt;
    try { writeAtomic(last, JSON.stringify({ fetchedAt: payload.meta.fetchedAt, ft })); } catch {}
  } catch (e) {
    console.error("[free-tokens] fetch failed:", e.message);
    const prev = readLast(last);
    if (!prev) {
      const marker = { error: true, meta: { generatedAt: new Date().toISOString() } };
      if (typeof e.status === "number") marker.status = e.status;
      if (typeof e.requestId === "string") marker.requestId = e.requestId;
      writeAtomic(path, "window.__FREE_TOKENS__ = " + JSON.stringify(marker) + ";\n");
      return null;
    }
    // 读不到 AIHOT 时用上次读到的，档位按本机现状重新算
    payload = buildPayload(prev.ft, local);
    payload.meta.fetchedAt = prev.fetchedAt;
    payload.meta.stale = true;
  }
  writeAtomic(path, "window.__FREE_TOKENS__ = " + JSON.stringify(payload) + ";\n");
  console.error(`[free-tokens] data.js: ${payload.deals.length} deals · ${Object.keys(payload.demoState.installed).length} providers${payload.demoState.configKnown ? "" : " · config unknown"}${payload.meta.stale ? " · stale" : ""}`);
  return payload;
}
