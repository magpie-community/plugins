import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import path, { basename, join } from "node:path";
import {
  getAntigravityActiveStatePath,
  getAntigravityAppDataDir,
  getAntigravityBrainDir,
  resolveHomeDir,
} from "./config.mjs";

export { getAntigravityAppDataDir };

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/;
const HEAD_BYTES = 16 * 1024;
const TAIL_BYTES = 512 * 1024;
const MAX_CACHE_ENTRIES = 80;
const MAX_DATE_MS = 8.64e15;
const TRANSCRIPT_NAMES = new Set(["transcript.jsonl", "transcript_full.jsonl"]);

const transcriptCache = new Map();

export function isValidConvId(id) {
  if (typeof id !== "string" || !id) return false;
  if (id.includes("..") || id.includes("/") || id.includes("\\") || id.includes("\0")) return false;
  return ID_RE.test(id);
}

function getAllowedBrainDirs() {
  const override = (process.env.ANTIGRAVITY_BRAIN_DIR || "").trim();
  if (override) {
    // 显式覆盖 ANTIGRAVITY_BRAIN_DIR 时仅允许该目录，隔离宿主默认目录
    return [override];
  }
  const dirs = [];
  const primary = getAntigravityBrainDir();
  if (primary) dirs.push(primary);
  const secondary = join(getAntigravityAppDataDir(), "brain");
  if (secondary && !dirs.includes(secondary)) dirs.push(secondary);
  return dirs;
}

function safeRealpath(targetPath) {
  const resolved = path.resolve(targetPath);
  try {
    if (existsSync(resolved)) {
      return realpathSync(resolved);
    }
  } catch {
    // 忽略 realpath 失败，退回 resolve 结果
  }
  return resolved;
}

function normForCompare(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

export function isAllowedTranscriptPath(candidatePath, allowedDirs = getAllowedBrainDirs(), expectedConvId = "") {
  if (typeof candidatePath !== "string" || !candidatePath.trim() || candidatePath.includes("\0")) {
    return false;
  }
  const target = safeRealpath(candidatePath.trim());
  const base = basename(target).toLowerCase();
  if (!TRANSCRIPT_NAMES.has(base)) return false;

  const normTarget = normForCompare(target);
  for (const dir of allowedDirs) {
    if (!dir) continue;
    const resolvedDir = safeRealpath(dir);
    const normDir = normForCompare(resolvedDir);
    const rel = path.relative(normDir, normTarget);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      continue;
    }
    if (expectedConvId) {
      const firstSeg = rel.split(path.sep)[0] || "";
      if (normForCompare(firstSeg) !== normForCompare(expectedConvId)) {
        continue;
      }
    }
    return true;
  }
  return false;
}

export function findTranscriptPath(convDir, allowedDirs = null, expectedConvId = "") {
  const logDirs = [join(convDir, ".system_generated", "logs"), join(convDir, "logs")];
  for (const logDir of logDirs) {
    const fullPath = join(logDir, "transcript_full.jsonl");
    const stdPath = join(logDir, "transcript.jsonl");
    const hasFull =
      existsSync(fullPath) && (!allowedDirs || isAllowedTranscriptPath(fullPath, allowedDirs, expectedConvId));
    const hasStd =
      existsSync(stdPath) && (!allowedDirs || isAllowedTranscriptPath(stdPath, allowedDirs, expectedConvId));
    if (hasFull && hasStd) {
      try {
        const stFull = statSync(fullPath);
        const stStd = statSync(stdPath);
        if (stStd.size > 0 && stStd.mtimeMs > stFull.mtimeMs + 1000) {
          return stdPath;
        }
      } catch {
        // stat 失败时默认优先 transcript_full.jsonl
      }
      return fullPath;
    }
    if (hasFull) return fullPath;
    if (hasStd) return stdPath;
  }
  return "";
}

function isValidDateMs(ms) {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 && ms <= MAX_DATE_MS;
}

function normalizeActiveTsMs(data, filePath) {
  if (data && typeof data === "object") {
    const rawTs = data.updatedTs;
    if (typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0) {
      const ms = Math.round(rawTs < 1e12 ? rawTs * 1000 : rawTs);
      if (isValidDateMs(ms)) return ms;
    }
    if (typeof rawTs === "string" && /^\d+(?:\.\d+)?$/.test(rawTs.trim())) {
      const n = Number(rawTs.trim());
      if (Number.isFinite(n) && n > 0) {
        const ms = Math.round(n < 1e12 ? n * 1000 : n);
        if (isValidDateMs(ms)) return ms;
      }
    }
    if (typeof data.updatedAt === "string" && data.updatedAt.trim()) {
      const parsed = Date.parse(data.updatedAt.trim());
      if (isValidDateMs(parsed)) {
        return Math.round(parsed);
      }
    }
  }
  try {
    const mtime = Math.round(statSync(filePath).mtimeMs);
    return isValidDateMs(mtime) ? mtime : 0;
  } catch {
    return 0;
  }
}

export function readActiveState() {
  const explicitActive = (process.env.ANTIGRAVITY_ACTIVE_STATE || "").trim();
  const candidates = [];
  if (explicitActive) {
    // 显式指定 ANTIGRAVITY_ACTIVE_STATE 时只读取该单路径，绝不回退宿主默认文件
    candidates.push(explicitActive);
  } else {
    const home = resolveHomeDir();
    if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
      candidates.push(join(process.env.PLUGIN_DATA.trim(), "active_state.json"));
    }
    candidates.push(
      getAntigravityActiveStatePath(),
      join(home, ".gemini", "config", "plugins", "context-window", ".runtime", "active_state.json"),
    );
  }

  let best = null;
  let bestTsMs = -1;
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue;
      const data = JSON.parse(readFileSync(p, "utf-8"));
      if (data && typeof data === "object" && !Array.isArray(data)) {
        const tsMs = normalizeActiveTsMs(data, p);
        if (!best || tsMs > bestTsMs) {
          best = { ...data, _normalizedTsMs: tsMs };
          bestTsMs = tsMs;
        }
      }
    } catch {
      // 忽略损坏或并发写入中的文件
    }
  }
  return best;
}

function extractFallbackTitle(firstUserContent) {
  if (!firstUserContent) return "";
  let text = String(firstUserContent);
  const m = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (m) text = m[1];
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 42 ? `${text.slice(0, 42)}…` : text;
}

function readChunk(fd, offset, length) {
  const buf = Buffer.allocUnsafe(length);
  const read = readSync(fd, buf, 0, length, offset);
  return buf.subarray(0, read).toString("utf-8");
}

function extractTitleFromHead(fd, size) {
  const headText = readChunk(fd, 0, Math.min(size, HEAD_BYTES));
  for (const line of headText.split("\n")) {
    if (!line || !line.includes('"USER_INPUT"')) continue;
    try {
      const obj = JSON.parse(line);
      if (obj?.type === "USER_INPUT" && obj.content) {
        return extractFallbackTitle(obj.content);
      }
    } catch {
      // 可能在 chunk 边界截断
    }
  }
  return "";
}

function parseTokenNum(val, required = false) {
  if (val === undefined || val === null) {
    return required ? null : 0;
  }
  if (typeof val === "boolean" || typeof val === "object") {
    return null;
  }
  if (typeof val === "string" && !val.trim()) {
    return required ? null : 0;
  }
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) {
    return null;
  }
  return Math.round(n);
}

function parseLinesForTokens(lines) {
  let turnCount = 0;
  let stepCount = 0;
  let checkpointCount = 0;
  let firstUserText = "";
  let lastModel = "";
  let lastEntry = null;
  const cumulative = { uncachedInputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
  const allSteps = [];
  const compactions = [];

  for (const line of lines) {
    if (!line) continue;
    const hasUser = line.includes('"USER_INPUT"');
    const hasTok = line.includes('"input_tokens"');
    if (!hasUser && !hasTok) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;

    if (obj.type === "USER_INPUT") {
      turnCount += 1;
      if (!firstUserText && obj.content) {
        firstUserText = extractFallbackTitle(obj.content);
      }
    }

    if ("input_tokens" in obj && (obj.type === "PLANNER_RESPONSE" || obj.type === "CHECKPOINT")) {
      const uncached = parseTokenNum(obj.input_tokens, true);
      const cachedTok = parseTokenNum(obj.cache_read_tokens, false);
      const outputTok = parseTokenNum(obj.output_tokens, false);
      if (uncached === null || cachedTok === null || outputTok === null) {
        continue;
      }

      const promptTok = uncached + cachedTok;
      const usedTok = promptTok + outputTok;
      const cacheHitRate = promptTok > 0 ? cachedTok / promptTok : 0;

      stepCount += 1;
      if (obj.model && typeof obj.model === "string") lastModel = obj.model;

      cumulative.uncachedInputTokens += uncached;
      cumulative.cacheReadTokens += cachedTok;
      cumulative.outputTokens += outputTok;

      const stepIndex =
        typeof obj.step_index === "number" && Number.isFinite(obj.step_index)
          ? obj.step_index
          : stepCount;
      const entry = {
        stepIndex,
        type: obj.type,
        model: (typeof obj.model === "string" && obj.model) || lastModel || "auto",
        usedTokens: usedTok,
        promptTokens: promptTok,
        uncachedInputTokens: uncached,
        cacheReadTokens: cachedTok,
        outputTokens: outputTok,
        cacheHitRate,
        createdAt: obj.created_at || null,
      };
      if (obj.type === "CHECKPOINT") {
        checkpointCount += 1;
        compactions.push({
          stepIndex,
          type: "CHECKPOINT",
          model: entry.model,
          usedTokens: usedTok,
          promptTokens: promptTok,
          createdAt: entry.createdAt,
        });
      }
      lastEntry = entry;
      allSteps.push(entry);
    }
  }

  return {
    turnCount,
    stepCount,
    checkpointCount,
    firstUserText,
    lastModel: lastModel || "auto",
    lastEntry,
    cumulative,
    history: allSteps.slice(-30),
    compactions,
  };
}

export function parseTranscript(filePath) {
  if (!filePath) return null;
  let st;
  try {
    st = statSync(filePath);
  } catch {
    return null;
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const cached = transcriptCache.get(filePath);
  if (cached && cached.key === key) {
    // 刷新 LRU 顺序
    transcriptCache.delete(filePath);
    transcriptCache.set(filePath, cached);
    return cached.parsed;
  }

  let parsedBody = null;
  let headTitle = "";

  if (st.size <= TAIL_BYTES) {
    try {
      const raw = readFileSync(filePath, "utf-8");
      parsedBody = parseLinesForTokens(raw.split("\n"));
    } catch {
      return null;
    }
  } else {
    // 大文件优化：首部 16KB 提标题 + 尾部 512KB 提最近步数；若尾部无账单再全量兜底
    try {
      const fd = openSync(filePath, "r");
      try {
        headTitle = extractTitleFromHead(fd, st.size);
        const tailText = readChunk(fd, st.size - TAIL_BYTES, TAIL_BYTES);
        const tailLines = tailText.split("\n");
        tailLines.shift(); // 丢弃可能截断的首行
        parsedBody = parseLinesForTokens(tailLines);
      } finally {
        closeSync(fd);
      }
      if (!parsedBody.lastEntry) {
        const raw = readFileSync(filePath, "utf-8");
        parsedBody = parseLinesForTokens(raw.split("\n"));
      }
    } catch {
      return null;
    }
  }

  const safeMtimeMs =
    typeof st.mtimeMs === "number" && Number.isFinite(st.mtimeMs) && st.mtimeMs >= 0 && st.mtimeMs <= MAX_DATE_MS
      ? st.mtimeMs
      : 0;
  const parsed = {
    mtimeMs: safeMtimeMs,
    sizeBytes: st.size,
    ...parsedBody,
    firstUserText: headTitle || parsedBody.firstUserText,
  };

  if (transcriptCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = transcriptCache.keys().next().value;
    if (oldestKey !== undefined) transcriptCache.delete(oldestKey);
  }
  transcriptCache.set(filePath, { key, parsed });
  return parsed;
}

function isAllowedConvDir(convDir, allowedDirs = getAllowedBrainDirs(), expectedConvId = "") {
  const target = safeRealpath(convDir);
  const normTarget = normForCompare(target);
  for (const dir of allowedDirs) {
    if (!dir) continue;
    const normDir = normForCompare(safeRealpath(dir));
    const rel = path.relative(normDir, normTarget);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      continue;
    }
    if (expectedConvId) {
      const firstSeg = rel.split(path.sep)[0] || "";
      if (normForCompare(firstSeg) !== normForCompare(expectedConvId)) {
        continue;
      }
    }
    return true;
  }
  return false;
}

export function listBrainTranscripts() {
  const brainDir = getAntigravityBrainDir();
  const allowedDirs = getAllowedBrainDirs();
  if (!existsSync(brainDir)) return [];
  let entries = [];
  try {
    entries = readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const list = [];
  for (const ent of entries) {
    if ((!ent.isDirectory() && !ent.isSymbolicLink()) || !isValidConvId(ent.name)) continue;
    const convDir = join(brainDir, ent.name);
    if (!isAllowedConvDir(convDir, allowedDirs, ent.name)) continue;
    const tp = findTranscriptPath(convDir, allowedDirs, ent.name);
    if (tp && isAllowedTranscriptPath(tp, allowedDirs, ent.name)) {
      try {
        const st = statSync(tp);
        list.push({
          conversationId: ent.name,
          transcriptPath: tp,
          mtimeMs: isValidDateMs(st.mtimeMs) ? st.mtimeMs : 0,
          hasLogs: true,
        });
        continue;
      } catch {
        // stat 失败继续检测空日志目录
      }
    }
    const sysLogsDir = join(convDir, ".system_generated", "logs");
    const stdLogsDir = join(convDir, "logs");
    const hasLogsDir =
      (existsSync(sysLogsDir) && isAllowedConvDir(sysLogsDir, allowedDirs, ent.name)) ||
      (existsSync(stdLogsDir) && isAllowedConvDir(stdLogsDir, allowedDirs, ent.name));
    if (hasLogsDir) {
      try {
        const stDir = statSync(convDir);
        list.push({
          conversationId: ent.name,
          transcriptPath: "",
          mtimeMs: isValidDateMs(stDir.mtimeMs) ? stDir.mtimeMs : 0,
          hasLogs: false,
        });
      } catch {
        // 忽略目录 stat 失败
      }
    }
  }
  list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return list;
}

export function resolveSessionTranscriptPath(
  convId,
  active,
  brainDir = getAntigravityBrainDir(),
  allowedDirs = getAllowedBrainDirs(),
) {
  if (!isValidConvId(convId)) return "";
  if (active?.activeConversationId === convId && active.activeTranscriptPath) {
    if (isAllowedTranscriptPath(active.activeTranscriptPath, allowedDirs, convId) && existsSync(active.activeTranscriptPath)) {
      return active.activeTranscriptPath;
    }
  }
  const sessTp = active?.sessions?.[convId]?.transcriptPath;
  if (sessTp && isAllowedTranscriptPath(sessTp, allowedDirs, convId) && existsSync(sessTp)) {
    return sessTp;
  }
  const fallback = findTranscriptPath(join(brainDir, convId), allowedDirs, convId);
  if (fallback && isAllowedTranscriptPath(fallback, allowedDirs, convId)) {
    return fallback;
  }
  return "";
}

export function resolveActiveConversation(requestedId = "") {
  const brainDir = getAntigravityBrainDir();
  const allowedDirs = getAllowedBrainDirs();
  const active = readActiveState();

  if (requestedId) {
    if (!isValidConvId(requestedId)) {
      return {
        conversationId: requestedId,
        selectedConversationId: requestedId,
        transcriptPath: "",
        source: "selected_empty",
        hasLogs: false,
        parsed: null,
      };
    }
    const tp = resolveSessionTranscriptPath(requestedId, active, brainDir, allowedDirs);
    const parsed = tp ? parseTranscript(tp) : null;
    if (parsed && parsed.stepCount > 0) {
      return {
        conversationId: requestedId,
        selectedConversationId: requestedId,
        transcriptPath: tp,
        source: "selected",
        hasLogs: true,
        parsed,
      };
    }
    return {
      conversationId: requestedId,
      selectedConversationId: requestedId,
      transcriptPath: tp || "",
      source: "selected_empty",
      hasLogs: false,
      parsed: parsed || null,
    };
  }

  const transcripts = listBrainTranscripts();
  let latestValid = null;
  let latestValidParsed = null;
  for (const item of transcripts) {
    if (!item.transcriptPath) continue;
    const p = parseTranscript(item.transcriptPath);
    if (p && p.stepCount > 0) {
      latestValid = item;
      latestValidParsed = p;
      break;
    }
  }

  if (active?.activeConversationId && isValidConvId(active.activeConversationId)) {
    const cid = active.activeConversationId;
    const activeTsMs = active._normalizedTsMs || 0;
    if (!latestValid || activeTsMs >= latestValid.mtimeMs - 2000) {
      const tp = resolveSessionTranscriptPath(cid, active, brainDir, allowedDirs);
      const parsed = tp ? parseTranscript(tp) : null;
      if (parsed && parsed.stepCount > 0) {
        return {
          conversationId: cid,
          selectedConversationId: cid,
          transcriptPath: tp,
          source: "active_state",
          hasLogs: true,
          parsed,
        };
      }
      return {
        conversationId: cid,
        selectedConversationId: cid,
        transcriptPath: tp || "",
        source: "active_empty",
        hasLogs: false,
        parsed: parsed || null,
      };
    }
  }

  if (latestValid && latestValidParsed) {
    return {
      conversationId: latestValid.conversationId,
      selectedConversationId: latestValid.conversationId,
      transcriptPath: latestValid.transcriptPath,
      source: "latest_mtime",
      hasLogs: true,
      parsed: latestValidParsed,
    };
  }

  return {
    conversationId: "",
    selectedConversationId: "",
    transcriptPath: "",
    source: "none",
    hasLogs: false,
    parsed: null,
  };
}

export function getActiveConversationId() {
  return readActiveState()?.activeConversationId || "";
}
