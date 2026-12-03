// Plugin option parsing. Kept out of index.mjs on purpose: the repo's
// scripts/check.mjs loads every named export of a plugin entry as a plugin of
// its own, so a helper exported there fails the "no auth hook" check.

import { resolveMaxNodes } from "./similarity.mjs";

export const DEFAULT_PORT = 3490;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const number = (value, fallback) => {
  if (value === null || value === undefined || typeof value === "boolean") return fallback;
  if (typeof value === "string" && !value.trim()) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export function normalizeOptions(options = {}) {
  const candidate = number(options?.port, DEFAULT_PORT);
  const port =
    Number.isInteger(candidate) && candidate >= 1 && candidate <= 65535 ? candidate : DEFAULT_PORT;

  return {
    port,
    minSimilarity: clamp(number(options?.minSimilarity, 0.6), 0.35, 0.9),
    concurrency: clamp(number(options?.concurrency, 8), 1, 12),
    maxNodes: resolveMaxNodes(options?.maxNodes, { min: 20 }),
    idleMs: clamp(number(options?.idleMinutes, 5), 0, 240) * 60000,
    dataDir: typeof options?.dataDir === "string" ? options.dataDir.trim() : "",
    memoryDir: typeof options?.memoryDir === "string" ? options.memoryDir.trim() : "",
    vectorsPath: typeof options?.vectorsPath === "string" ? options.vectorsPath.trim() : "",
  };
}
