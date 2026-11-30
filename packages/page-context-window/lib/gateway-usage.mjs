import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { getMagpieConfigDir, resolveModelLimit } from "./config.mjs";

const TAIL_BYTES = 512 * 1024; // 仅尾读 512 KB，保证几十 MB 的 usage.jsonl 也能毫秒级响应

let usageCache = { path: "", key: "", rows: [] };

function inferProtocol(ep) {
  const p = String(ep || "").toLowerCase();
  if (p.includes("/messages")) return "anthropic";
  if (p.includes("/responses")) return "responses";
  if (p.includes("generatecontent") || p.includes("/gemini")) return "gemini";
  if (p.includes("/chat/completions")) return "chat";
  return p ? p.replace(/^\/v\d+\//, "") : "gateway";
}

function toInt(v) {
  if (v === null || v === undefined || typeof v === "boolean" || typeof v === "object") {
    return 0;
  }
  if (typeof v === "string" && !v.trim()) {
    return 0;
  }
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function parseTokenField(v) {
  if (v === undefined || v === null) return 0;
  if (typeof v === "boolean" || typeof v === "object") return null;
  if (typeof v === "string" && !v.trim()) return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

const MAX_DATE_MS = 8.64e15;

function safeIsoFromMs(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS) {
    return "";
  }
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function parseTimestamp(tVal) {
  if (typeof tVal === "number") {
    if (!Number.isFinite(tVal) || tVal <= 0) return { ts: 0, createdAt: "" };
    const ms = Math.round(tVal < 1e12 ? tVal * 1000 : tVal);
    const iso = safeIsoFromMs(ms);
    return iso ? { ts: ms, createdAt: iso } : { ts: 0, createdAt: "" };
  }
  if (typeof tVal === "string") {
    const s = tVal.trim();
    if (!s) return { ts: 0, createdAt: "" };
    if (/^\d+(?:\.\d+)?$/.test(s)) {
      const num = Number(s);
      if (Number.isFinite(num) && num > 0) {
        const ms = Math.round(num < 1e12 ? num * 1000 : num);
        const iso = safeIsoFromMs(ms);
        return iso ? { ts: ms, createdAt: iso } : { ts: 0, createdAt: "" };
      }
      return { ts: 0, createdAt: "" };
    }
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_DATE_MS) {
      return { ts: Math.round(parsed), createdAt: s };
    }
  }
  return { ts: 0, createdAt: "" };
}

function parseStatus(v) {
  if (v === undefined || v === null || v === "") return 200;
  if (typeof v === "boolean" || typeof v === "object") return 200;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 200;
}

function clearUsageCache() {
  usageCache = { path: "", key: "", rows: [] };
}

function readTailText(filePath, size) {
  if (size <= 0) return [];
  const fd = openSync(filePath, "r");
  try {
    const start = Math.max(0, size - TAIL_BYTES);
    const len = size - start;
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = readSync(fd, buf, 0, len, start);
    const text = buf.subarray(0, bytesRead).toString("utf-8");
    const lines = text.split("\n");
    // 若从文件中间开始读，丢弃首段不完整行
    if (start > 0 && lines.length > 0) lines.shift();
    return lines;
  } finally {
    closeSync(fd);
  }
}

export function getUsageFilePath(configDir = "") {
  const base = configDir || getMagpieConfigDir();
  return join(base, "usage.jsonl");
}

function loadRawGatewayRows(configDir = "") {
  const filePath = getUsageFilePath(configDir);
  if (!existsSync(filePath)) {
    if (usageCache.path === filePath) clearUsageCache();
    return { exists: false, path: filePath, rows: [], error: null };
  }

  let st;
  try {
    st = statSync(filePath);
  } catch (err) {
    clearUsageCache();
    return { exists: false, path: filePath, rows: [], error: err?.message || "stat_failed" };
  }
  const key = `${st.mtimeMs}:${st.size}`;
  if (usageCache.path === filePath && usageCache.key === key) {
    return { exists: true, path: filePath, rows: usageCache.rows, error: null };
  }

  let lines;
  try {
    lines = readTailText(filePath, st.size);
  } catch (err) {
    clearUsageCache();
    return { exists: true, path: filePath, rows: [], error: err?.message || "read_failed" };
  }

  const rows = [];
  for (const line of lines) {
    if (!line || !line.includes("{")) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;

    const inTok = parseTokenField(obj.in);
    const cacheRead = parseTokenField(obj.cache_read);
    const cacheWrite = parseTokenField(obj.cache_write);
    const outTok = parseTokenField(obj.out);
    if (inTok === null || cacheRead === null || cacheWrite === null || outTok === null) {
      continue;
    }

    const uncachedInput = inTok + cacheWrite;
    const promptTokens = uncachedInput + cacheRead;
    const usedTokens = promptTokens + outTok;
    if (usedTokens <= 0) continue;

    const model = String(obj.served || obj.model || obj.req || "unknown");
    const { ts, createdAt } = parseTimestamp(obj.t);

    rows.push({
      id: obj.route_id ?? `${ts}-${rows.length}`,
      ts,
      createdAt,
      agent: String(obj.agent || "unknown"),
      provider: String(obj.provider || ""),
      protocol: inferProtocol(obj.ep),
      model,
      usedTokens,
      promptTokens,
      uncachedInputTokens: uncachedInput,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: outTok,
      cacheHitRate: promptTokens > 0 ? cacheRead / promptTokens : 0,
      durationMs: toInt(obj.ms),
      status: parseStatus(obj.status),
    });
  }

  usageCache = { path: filePath, key, rows };
  return { exists: true, path: filePath, rows, error: null };
}

export function readGatewayOverview(cfg, { configDir = "", limitOverride = 0, maxRows = 60 } = {}) {
  const raw = loadRawGatewayRows(configDir);
  const allRows = raw.rows;
  const recentSlice = allRows.slice(-Math.max(1, maxRows));

  // 为每一行按自身模型独立计算窗口上限与占比（支持用户手动覆写上限）
  const enriched = recentSlice.map((r) => {
    const limitTokens = resolveModelLimit(r.model, cfg, limitOverride);
    return {
      ...r,
      limitTokens,
      usageRatio: limitTokens > 0 ? r.usedTokens / limitTokens : 0,
    };
  });

  const latest = enriched.length > 0 ? enriched[enriched.length - 1] : null;
  const recent = enriched.slice().reverse();

  const byAgent = new Map();
  const byModel = new Map();
  let totalUsed = 0;
  let totalPrompt = 0;
  let totalCached = 0;
  let totalOutput = 0;

  for (const item of enriched) {
    totalUsed += item.usedTokens;
    totalPrompt += item.promptTokens;
    totalCached += item.cacheReadTokens;
    totalOutput += item.outputTokens;

    const a = byAgent.get(item.agent) || {
      agent: item.agent,
      requests: 0,
      usedTokens: 0,
      cacheReadTokens: 0,
      promptTokens: 0,
    };
    a.requests += 1;
    a.usedTokens += item.usedTokens;
    a.cacheReadTokens += item.cacheReadTokens;
    a.promptTokens += item.promptTokens;
    byAgent.set(item.agent, a);

    const m = byModel.get(item.model) || {
      model: item.model,
      requests: 0,
      lastUsedTokens: 0,
      limitTokens: item.limitTokens,
      cacheReadTokens: 0,
      promptTokens: 0,
    };
    m.requests += 1;
    m.lastUsedTokens = item.usedTokens;
    m.cacheReadTokens += item.cacheReadTokens;
    m.promptTokens += item.promptTokens;
    byModel.set(item.model, m);
  }

  return {
    exists: raw.exists,
    path: raw.path,
    totalRequests: allRows.length,
    latest,
    recent,
    history: enriched.slice(-40).reverse(),
    summary: {
      requests: enriched.length,
      totalUsedTokens: totalUsed,
      totalPromptTokens: totalPrompt,
      totalCacheReadTokens: totalCached,
      totalOutputTokens: totalOutput,
      avgCacheHitRate: totalPrompt > 0 ? totalCached / totalPrompt : 0,
      byAgent: Array.from(byAgent.values()).sort((a, b) => b.requests - a.requests),
      byModel: Array.from(byModel.values()).sort((a, b) => b.lastUsedTokens - a.lastUsedTokens),
    },
  };
}
