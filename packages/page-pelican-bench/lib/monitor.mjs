import { randomBytes } from "node:crypto";
import { promises as filesystem } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PROMPT, MAX_OUTPUT_CHARS } from "./core.mjs";

export const MIN_MONITOR_INTERVAL_MS = 3_600_000;
const LEGACY_MIN_MONITOR_INTERVAL_MS = 300_000;
export const DEFAULT_MONITOR_CONFIG = Object.freeze({ enabled: false, models: [], intervalMs: MIN_MONITOR_INTERVAL_MS,
  prompt: DEFAULT_PROMPT, concurrency: 3, timeoutMs: 600_000 });
const HISTORY_LIMIT = 50;
const ARTWORK_STORAGE_LIMIT_BYTES = 8 * 1024 * 1024;
const ARTWORK_KINDS = new Set(["html", "svg"]);
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const errorText = (error) => String(error?.message || error || "巡检执行失败。").slice(0, 800);
const clone = (value) => JSON.parse(JSON.stringify(value));
const modelInfo = (model) => ({ id: String(model.id), name: String(model.name || model.id), provider: String(model.provider || "Magpie") });

function configOf(input, minimumIntervalMs = MIN_MONITOR_INTERVAL_MS) {
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.enabled !== "boolean") throw badRequest("巡检 enabled 必须是布尔值。");
  if (!Array.isArray(input.models) || input.models.length > 64 || input.models.some((id) => typeof id !== "string" || !id)
    || (input.enabled && !input.models.length)) throw badRequest("启用巡检时请选择 1–64 个实际模型。");
  if (!Number.isInteger(input.intervalMs) || input.intervalMs < minimumIntervalMs || input.intervalMs > 604_800_000) throw badRequest("巡检间隔应为 1 小时至 7 天的整数毫秒。");
  if (typeof input.prompt !== "string" || !input.prompt.trim() || input.prompt.length > 32_000) throw badRequest("题目不能为空且不能超过 32,000 字符。");
  if (!Number.isInteger(input.concurrency) || input.concurrency < 1 || input.concurrency > 8) throw badRequest("并发数应为 1–8。");
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs < 60_000 || input.timeoutMs > 3_600_000) throw badRequest("等待上限应为 1–60 分钟。");
  return { enabled: input.enabled, models: [...new Set(input.models)], intervalMs: input.intervalMs,
    prompt: input.prompt, concurrency: input.concurrency, timeoutMs: input.timeoutMs };
}

// Only this plugin-owned file is ever written. The temporary file and final file
// have private modes; rename makes a failed save leave the previous config intact.
async function atomicSave(dataDir, value) {
  if (!dataDir) return;
  await filesystem.mkdir(dataDir, { recursive: true, mode: 0o700 });
  await filesystem.chmod(dataDir, 0o700);
  const temporary = join(dataDir, `monitor.json.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  let file;
  try {
    file = await filesystem.open(temporary, "wx", 0o600);
    await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await file.sync();
    await file.close();
    file = null;
    await filesystem.rename(temporary, join(dataDir, "monitor.json"));
  } catch (error) {
    await file?.close().catch(() => {});
    await filesystem.unlink(temporary).catch(() => {});
    throw error;
  }
}

function resultSummary(result, config, now) {
  const startedAt = Number.isFinite(result?.startedAt) ? result.startedAt : now;
  const endedAt = Number.isFinite(result?.endedAt) ? result.endedAt : now;
  const results = (result?.records || []).slice(0, 64).map((row) => ({ model: modelInfo(row.model),
    status: String(row.status || "failed"), error: row.error ? errorText(row.error) : null,
    startedAt: Number.isFinite(row.startedAt) ? row.startedAt : startedAt,
    endedAt: Number.isFinite(row.endedAt) ? row.endedAt : endedAt }));
  // A queue/catalog exception still yields a useful failed summary, not a
  // misleading empty successful run. Raw model output is never persisted.
  if (!results.length) {
    for (const id of config.models) results.push({ model: modelInfo({ id }), status: "failed",
      error: errorText(result?.error || "巡检没有返回模型结果。"), startedAt, endedAt });
  }
  const success = results.filter((row) => row.status === "completed" && !row.error).length;
  return { id: result?.id || randomBytes(12).toString("hex"), source: "scheduled", startedAt, endedAt,
    success, failed: results.length - success, results };
}

function safeArtwork(value, savedAt) {
  if (!value || !ARTWORK_KINDS.has(value.kind) || typeof value.code !== "string"
    || !value.code || value.code.length > MAX_OUTPUT_CHARS) return null;
  return { kind: value.kind, code: value.code, savedAt: Number.isFinite(savedAt) ? savedAt : Date.now() };
}

function boundArtworkStorage(rows) {
  let bytes = 0;
  return rows.map((row) => {
    if (!row.lastArtwork) return row;
    const size = Buffer.byteLength(row.lastArtwork.code, "utf8");
    if (bytes + size > ARTWORK_STORAGE_LIMIT_BYTES) {
      const { lastArtwork: _discarded, ...withoutArtwork } = row;
      return withoutArtwork;
    }
    bytes += size;
    return row;
  });
}

function publicHealth(rows) {
  return rows.map(({ model, status, error, checkedAt, lastArtwork }) => ({ model, status, error, checkedAt,
    ...(lastArtwork ? { lastArtwork: { kind: lastArtwork.kind, savedAt: lastArtwork.savedAt } } : {}) }));
}

function restoredSummary(value) {
  if (!value || typeof value.id !== "string" || !Number.isFinite(value.startedAt) || !Number.isFinite(value.endedAt)
    || !Array.isArray(value.results) || !value.results.length || value.results.length > 64) throw new Error("巡检摘要格式不正确。");
  const records = value.results.map((row) => {
    if (!row?.model || typeof row.model.id !== "string" || !row.model.id || typeof row.status !== "string") throw new Error("巡检结果格式不正确。");
    return row;
  });
  return resultSummary({ ...value, records }, { models: [] }, value.endedAt);
}

/** Server-side scheduling with no browser dependency. Clock injection is only
 * for deterministic tests; production uses unref'ed process-local setTimeout. */
export async function createMonitor({ dataDir, listModels, isBusy, run, clock, deferStart = false } = {}) {
  const now = () => clock?.now ? clock.now() : Date.now();
  const later = (fn, delay) => clock?.setTimeout ? clock.setTimeout(fn, delay) : setTimeout(fn, delay);
  const clear = (timer) => clock?.clearTimeout ? clock.clearTimeout(timer) : clearTimeout(timer);
  let config = clone(DEFAULT_MONITOR_CONFIG);
  let nextRunAt = null;
  let running = false;
  let lastError = null;
  let skipped = 0;
  let history = [];
  let health = [];
  let timer = null;
  let closed = false;
  let started = !deferStart;
  let mutations = Promise.resolve();
  let persistenceFailed = false;
  const pending = new Set();
  const snapshot = () => clone({ config, nextRunAt, running, lastError, skipped, history, health: publicHealth(health) });
  const diskValue = (overrides = {}) => ({ config, nextRunAt, lastError, skipped, history, health, ...overrides });
  const enqueue = (fn) => {
    const work = mutations.then(fn);
    mutations = work.catch(() => {});
    return work;
  };
  async function persistProgress() {
    try { await atomicSave(dataDir, diskValue()); persistenceFailed = false; }
    catch (error) { persistenceFailed = true; lastError = `巡检状态保存失败：${errorText(error)}`; }
  }
  function arm() {
    if (timer !== null) clear(timer);
    timer = null;
    if (closed || !started || !config.enabled || nextRunAt === null) return;
    timer = later(() => {
      timer = null;
      // Every timer promise has a rejection handler, including filesystem and
      // unexpected runner failures. Never use an async setInterval callback.
      const work = trigger().catch((error) => { lastError = errorText(error); });
      pending.add(work);
      void work.then(() => pending.delete(work));
      return work;
    }, Math.max(0, nextRunAt - now()));
    timer?.unref?.();
  }
  async function trigger() {
    const selected = await enqueue(async () => {
      if (closed || !started || !config.enabled) return null;
      nextRunAt = now() + config.intervalMs;
      arm();
      if (running || isBusy()) {
        skipped++;
        await persistProgress();
        return null;
      }
      running = true;
      return clone(config);
    });
    if (!selected) return;
    let result;
    const startedAt = now();
    try { result = await run(selected); }
    catch (error) {
      // Manual/retry work may win the catalog-read race. Treat that exactly as
      // an already busy due time: skip, never overwrite that job or its rows.
      if (error?.status === 409) {
        await enqueue(async () => { running = false; skipped++; await persistProgress(); });
        return;
      }
      result = { startedAt, endedAt: now(), error: errorText(error) };
    }
    await enqueue(async () => {
      running = false;
      const summary = resultSummary(result, selected, now());
      history = [summary, ...history].slice(0, HISTORY_LIMIT);
      const latest = new Map(health.map((row) => [row.model.id, row]));
      const sourceRows = new Map((result?.records || []).map((row) => [row.model?.id, row]));
      for (const row of summary.results) {
        const previous = latest.get(row.model.id);
        const source = sourceRows.get(row.model.id);
        const lastArtwork = (source?.status === "completed" && !source.error
          ? safeArtwork(source.artwork, row.endedAt ?? summary.endedAt) : null)
          || previous?.lastArtwork;
        latest.set(row.model.id, { model: row.model, status: row.status,
          error: row.error, checkedAt: row.endedAt ?? summary.endedAt,
          ...(lastArtwork ? { lastArtwork } : {}) });
      }
      const orderedHealth = [...latest.values()].sort((a, b) => b.checkedAt - a.checkedAt).slice(0, 4096);
      health = boundArtworkStorage(orderedHealth);
      lastError = summary.failed ? summary.results.find((row) => row.status !== "completed" || row.error)?.error
        || `${summary.failed} 个模型未正常完成。` : null;
      await persistProgress();
    });
  }
  async function saveInside(input, validateModels = true) {
    if (closed) throw Object.assign(new Error("插件服务正在关闭。"), { status: 503 });
    const candidate = configOf(input);
    if (validateModels && candidate.models.length) {
      const catalog = new Set((await listModels()).map((model) => model.id));
      if (candidate.models.some((id) => !catalog.has(id))) throw badRequest("所选模型不在当前 Magpie 目录中，请刷新模型列表。");
    }
    const next = candidate.enabled ? now() + candidate.intervalMs : null;
    // Commit in memory and arm only after the atomic write succeeds. In
    // particular, an unwritable dataDir must never return enabled: true.
    try { await atomicSave(dataDir, diskValue({ config: candidate, nextRunAt: next, lastError: null })); }
    catch (error) {
      lastError = `巡检配置保存失败：${errorText(error)}`;
      throw Object.assign(new Error("巡检配置未保存，请检查插件数据目录权限。"), { status: 500 });
    }
    config = candidate;
    persistenceFailed = false;
    nextRunAt = next;
    lastError = null;
    arm();
    return snapshot();
  }
  if (dataDir) {
    try {
      const saved = JSON.parse(await filesystem.readFile(join(dataDir, "monitor.json"), "utf8"));
      // Only persisted configurations may use the old, previously valid limit.
      // Validate the entire config before raising its interval; API saves never
      // take this compatibility path and must already meet the one-hour limit.
      const restored = configOf(saved.config, LEGACY_MIN_MONITOR_INTERVAL_MS);
      const migrated = restored.intervalMs < MIN_MONITOR_INTERVAL_MS;
      if (migrated) restored.intervalMs = MIN_MONITOR_INTERVAL_MS;
      const summaries = Array.isArray(saved.history) ? saved.history.slice(0, HISTORY_LIMIT).map(restoredSummary) : [];
      const latest = new Map();
      for (const row of (Array.isArray(saved.health) ? saved.health : []).slice(0, 4096)) {
        if (!row?.model || typeof row.model.id !== "string" || typeof row.status !== "string" || !Number.isFinite(row.checkedAt)) throw new Error("巡检健康摘要格式不正确。");
        const lastArtwork = safeArtwork(row.lastArtwork, row.lastArtwork?.savedAt);
        latest.set(row.model.id, { model: modelInfo(row.model), status: row.status,
          error: row.error ? errorText(row.error) : null, checkedAt: row.checkedAt,
          ...(lastArtwork ? { lastArtwork } : {}) });
      }
      config = restored;
      history = summaries;
      health = boundArtworkStorage([...latest.values()].sort((a, b) => b.checkedAt - a.checkedAt));
      skipped = Number.isSafeInteger(saved.skipped) && saved.skipped >= 0 ? saved.skipped : 0;
      lastError = saved.lastError ? errorText(saved.lastError) : null;
      const restoredAt = now();
      // Non-migrated future deadlines survive a restart. Migrated configurations
      // always wait a full hour from restoration, even if the old timer was due
      // in seconds. Overdue deadlines never cause startup calls or catch-up.
      nextRunAt = config.enabled ? !migrated && Number.isFinite(saved.nextRunAt) && saved.nextRunAt > restoredAt
        ? Math.min(saved.nextRunAt, restoredAt + config.intervalMs) : restoredAt + config.intervalMs : null;
      if (migrated) {
        try { await atomicSave(dataDir, diskValue()); }
        catch (error) {
          // Keep restored history/health/artworks available even if migration
          // cannot be saved, but never run with a failed persistent transition.
          config = { ...config, enabled: false };
          nextRunAt = null;
          lastError = `巡检间隔已提升至 1 小时，但迁移保存失败，已安全暂停：${errorText(error)}`;
        }
      }
    } catch (error) {
      if (error.code !== "ENOENT") lastError = `无法恢复巡检配置，已安全暂停：${errorText(error)}`;
    }
  }
  arm();
  return {
    snapshot,
    artwork(modelId) {
      const row = health.find((item) => item.model.id === modelId);
      return row?.lastArtwork ? clone(row.lastArtwork) : null;
    },
    start() {
      if (closed || started) return;
      started = true;
      // A delayed bind must not turn an elapsed restored deadline into an
      // immediate startup call. Begin at a future interval in that case.
      if (config.enabled && nextRunAt <= now()) nextRunAt = now() + config.intervalMs;
      arm();
    },
    save: (input) => enqueue(() => saveInside(input)),
    toggle: (enabled) => enqueue(() => {
      if (typeof enabled !== "boolean") throw badRequest("巡检 enabled 必须是布尔值。");
      // Pausing must remain possible even if the gateway/catalog is offline.
      return saveInside({ ...config, enabled }, enabled);
    }),
    async close({ flush = false } = {}) {
      closed = true;
      if (timer !== null) clear(timer);
      timer = null;
      await Promise.all([...pending]);
      await mutations;
      // A cooperating successor may not restore a stale disk snapshot after
      // an old round's save failed. Retest the pending write before handover;
      // the server reports a failure and releases its listener either way.
      if (flush && persistenceFailed) {
        await atomicSave(dataDir, diskValue());
        persistenceFailed = false;
      }
    },
  };
}
