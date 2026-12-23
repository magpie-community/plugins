import fs from "node:fs";
import path from "node:path";
import { pluginDataDir } from "./magpie.js";

const SNAPSHOT_VERSION = 1;
const SNAPSHOT_CACHE_LIMIT = 8;
const snapshotCache = new Map();
const BASE_COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const EXACT_COLLATOR = new Intl.Collator("zh-CN", { numeric: true });

export function defaultSnapshotFile() {
  return path.join(pluginDataDir(), "model-snapshot.json");
}

function text(value) {
  return value == null ? "" : String(value).trim();
}

function modelKey(id) {
  return text(id);
}

function channelKey(id) {
  return text(id).toLowerCase();
}

function compareText(a, b) {
  const left = text(a);
  const right = text(b);
  return BASE_COLLATOR.compare(left, right) || EXACT_COLLATOR.compare(left, right);
}

function normalizeSnapshot(snapshot, fallbackUpdatedAt = "") {
  if (!snapshot || !Array.isArray(snapshot.channels)) return null;
  const grouped = new Map();
  for (const source of snapshot.channels) {
    const id = text(source?.id);
    const key = channelKey(id);
    if (!key) continue;
    if (!Array.isArray(source?.models)) return null;
    let group = grouped.get(key);
    if (!group) {
      group = { id, label: "", sources: [] };
      grouped.set(key, group);
    }
    if (!group.label) group.label = text(source?.label) || text(source?.name) || id;
    group.sources.push(source);
  }
  const channels = [];
  for (const group of grouped.values()) {
    const completeSources = group.sources.filter((source) => source?.complete !== false);
    const sources = completeSources.length ? completeSources : group.sources;
    const models = new Map();
    for (const source of sources) {
      for (const model of source.models) {
        const modelId = text(model?.id);
        const idKey = modelKey(modelId);
        if (!idKey || models.has(idKey)) continue;
        models.set(idKey, {
          id: modelId,
          name: text(model?.name) || modelId,
        });
      }
    }
    channels.push({
      id: group.id,
      label: group.label,
      complete: completeSources.length > 0,
      models: [...models.values()]
        .sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id)),
    });
  }
  return {
    version: SNAPSHOT_VERSION,
    updatedAt: text(snapshot.updatedAt) || fallbackUpdatedAt,
    channels: channels.sort((a, b) => compareText(a.label, b.label) || compareText(a.id, b.id)),
  };
}

function emptyChanges(checkedAt = "") {
  return {
    checkedAt,
    baselineAt: "",
    added: [],
    removed: [],
    addedCount: 0,
    removedCount: 0,
    addedChannels: 0,
    removedChannels: 0,
    baselineReady: false,
  };
}

export function snapshotFromData(data, now = new Date().toISOString()) {
  const channels = (Array.isArray(data?.channels) ? data.channels : []).map((channel) => ({
    id: text(channel?.id),
    label: text(channel?.label) || text(channel?.name) || text(channel?.id),
    complete: channel?.catalogMissing !== true,
    models: (Array.isArray(channel?.models) ? channel.models : []).map((model) => ({
      id: text(model?.model),
      name: text(model?.displayName) || text(model?.model),
    })),
  }));
  return normalizeSnapshot({ version: SNAPSHOT_VERSION, updatedAt: now, channels }, now);
}

function rememberSnapshot(file, raw, value) {
  snapshotCache.delete(file);
  snapshotCache.set(file, { raw, value });
  if (snapshotCache.size > SNAPSHOT_CACHE_LIMIT) {
    snapshotCache.delete(snapshotCache.keys().next().value);
  }
}

function readSnapshot(file) {
  const target = path.resolve(file);
  let raw;
  try {
    raw = fs.readFileSync(target, "utf8");
  } catch {
    // Missing, unreadable and malformed snapshots all start a fresh baseline. The
    // current data is still a valid snapshot; no stale partial file is trusted.
    snapshotCache.delete(target);
    return null;
  }
  const cached = snapshotCache.get(target);
  if (cached && cached.raw === raw) {
    rememberSnapshot(target, raw, cached.value);
    return cached.value;
  }
  try {
    const value = JSON.parse(raw);
    if (value?.version !== SNAPSHOT_VERSION || !Array.isArray(value.channels)) {
      snapshotCache.delete(target);
      return null;
    }
    const normalized = normalizeSnapshot(value);
    if (!normalized) {
      snapshotCache.delete(target);
      return null;
    }
    rememberSnapshot(target, raw, normalized);
    return normalized;
  } catch {
    snapshotCache.delete(target);
    return null;
  }
}

function writeSnapshot(file, snapshot) {
  const target = path.resolve(file);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  const body = JSON.stringify(snapshot, null, 2);
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, body, "utf8");
    fs.renameSync(temp, target);
    rememberSnapshot(target, body, snapshot);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* keep the original error */ }
    throw new Error(`模型快照写入失败：${target}（${error.message}）`);
  }
}

function channelMap(snapshot) {
  return new Map((snapshot?.channels || []).map((channel) => [channelKey(channel.id), channel]));
}

function sameSnapshot(before, after) {
  if (!before || !after) return before === after;
  const left = channelMap(before);
  const right = channelMap(after);
  if (left.size !== right.size) return false;
  for (const [key, channel] of left) {
    const next = right.get(key);
    if (!next || channel.complete !== next.complete) return false;
    if (text(channel.label).toLowerCase() !== text(next.label).toLowerCase()) return false;
    if (channel.models.length !== next.models.length) return false;
    const modelKeys = new Set(next.models.map((model) => modelKey(model.id)));
    if (channel.models.some((model) => !modelKeys.has(modelKey(model.id)))) return false;
  }
  return true;
}

function groupChanges(previous, current) {
  const before = channelMap(previous);
  const after = channelMap(current);
  const added = [];
  const removed = [];

  for (const [key, channel] of after) {
    if (!channel.complete) continue;
    const old = before.get(key);
    if (old && !old.complete) continue;
    const oldModels = new Map((old?.models || []).map((model) => [modelKey(model.id), model]));
    const models = channel.models.filter((model) => !oldModels.has(modelKey(model.id)));
    if (models.length) added.push({ channelId: channel.id, channelName: channel.label, models });
  }

  for (const [key, channel] of before) {
    if (!channel.complete) continue;
    const next = after.get(key);
    if (next && !next.complete) continue;
    const nextModels = new Set((next?.models || []).map((model) => modelKey(model.id)));
    const models = channel.models.filter((model) => !nextModels.has(modelKey(model.id)));
    if (models.length) removed.push({ channelId: channel.id, channelName: channel.label, models });
  }

  const byName = (a, b) => compareText(a.channelName, b.channelName) || compareText(a.channelId, b.channelId);
  added.sort(byName);
  removed.sort(byName);
  return { added, removed };
}

function diffNormalizedSnapshots(before, after, checkedAt) {
  const { added, removed } = groupChanges(before, after);
  return {
    checkedAt,
    baselineAt: before.updatedAt || "",
    added,
    removed,
    addedCount: added.reduce((sum, channel) => sum + channel.models.length, 0),
    removedCount: removed.reduce((sum, channel) => sum + channel.models.length, 0),
    addedChannels: added.length,
    removedChannels: removed.length,
    baselineReady: true,
  };
}

export function diffSnapshots(previous, current, checkedAt = new Date().toISOString()) {
  const before = normalizeSnapshot(previous);
  if (!before) return { ...emptyChanges(checkedAt), baselineReady: false };
  const after = normalizeSnapshot(current, checkedAt);
  return diffNormalizedSnapshots(before, after, checkedAt);
}

export function trackModelChanges({ file = defaultSnapshotFile(), data, enabled = true, now = new Date().toISOString() } = {}) {
  if (!enabled) return emptyChanges(now);
  const targetFile = text(file) || defaultSnapshotFile();
  const current = snapshotFromData(data, now);
  const previous = readSnapshot(targetFile);
  const unchanged = Boolean(previous && sameSnapshot(previous, current));
  if (unchanged) current.updatedAt = previous.updatedAt || now;
  const changes = previous
    ? diffNormalizedSnapshots(previous, current, now)
    : { ...emptyChanges(now), baselineReady: false };
  if (!previous || !unchanged) writeSnapshot(targetFile, current);
  return changes;
}

export { emptyChanges };
