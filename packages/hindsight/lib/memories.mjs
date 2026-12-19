import { ApiError, Hindsight } from "./hindsight.mjs";

const TYPES = new Set(["world", "experience", "observation"]);
const MODES = new Set(["stats", "list", "documents", "recall"]);
const MAX_LIMIT = 30;
const MAX_TEXT = 600;

function validBank(value, fallback) {
  const bank = typeof value === "string" ? value.trim() : "";
  if (!bank) return fallback;
  if (bank.length > 128 || /[\s/?#\\]/.test(bank)) throw new ApiError("invalid");
  return bank;
}

function clip(text, max = MAX_TEXT) {
  if (typeof text !== "string") return "";
  const trimmed = text.replace(/\u0000/g, "").trim();
  return trimmed.length > max ? trimmed.slice(0, max) + "…" : trimmed;
}

function cleanTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.filter(t => typeof t === "string" && t.length <= 80).slice(0, 8);
}

export async function browseMemories(config, input = {}, { fetcher = fetch } = {}) {
  const mode = MODES.has(input.mode) ? input.mode : "list";
  const bank = validBank(input.bank, config.bank);
  const client = new Hindsight({ ...config, bank }, fetcher);
  const base = "/v1/default/banks/" + encodeURIComponent(bank);
  const started = Date.now();

  if (mode === "stats") {
    const data = await client.request(base + "/stats", undefined, { timeoutMs: 4000 });
    return {
      mode, bank, ms: Date.now() - started,
      stats: {
        totalNodes: Number(data?.total_nodes) || 0,
        totalDocuments: Number(data?.total_documents) || 0,
        totalObservations: Number(data?.total_observations) || 0,
        totalLinks: Number(data?.total_links) || 0,
        pendingOperations: Number(data?.pending_operations) || 0,
        failedOperations: Number(data?.failed_operations) || 0,
        byType: data?.nodes_by_fact_type && typeof data.nodes_by_fact_type === "object" ? {
          world: Number(data.nodes_by_fact_type.world) || 0,
          experience: Number(data.nodes_by_fact_type.experience) || 0,
          observation: Number(data.nodes_by_fact_type.observation) || 0
        } : null,
        lastWriteAt: typeof data?.last_memory_write_at === "string" ? data.last_memory_write_at : "",
        lastConsolidatedAt: typeof data?.last_consolidated_at === "string" ? data.last_consolidated_at : ""
      }
    };
  }

  const limit = Math.min(MAX_LIMIT, Math.max(1, Number.isInteger(input.limit) ? input.limit : 15));
  const offset = Math.min(5000, Math.max(0, Number.isInteger(input.offset) ? input.offset : 0));
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 256) : "";

  if (mode === "recall") {
    if (!q) return { mode, bank, ms: 0, total: 0, items: [] };
    const data = await client.request(base + "/memories/recall", {
      query: q,
      max_tokens: Math.min(4096, Math.max(128, config.recall_max_tokens || 1024)),
      budget: "low",
      include: { entities: null, chunks: null, source_facts: null }
    }, { timeoutMs: 8000 });
    const raw = Array.isArray(data?.results) ? data.results : [];
    const items = raw.slice(0, limit).map(item => ({
      id: typeof item?.id === "string" ? item.id : "",
      text: clip(item?.text),
      type: typeof item?.type === "string" ? item.type : (typeof item?.fact_type === "string" ? item.fact_type : ""),
      tags: cleanTags(item?.tags),
      context: clip(item?.context, 120),
      at: typeof item?.occurred_start === "string" ? item.occurred_start : (typeof item?.mentioned_at === "string" ? item.mentioned_at : ""),
      score: typeof item?.score === "number" ? item.score : null
    })).filter(item => item.text);
    return { mode, bank, ms: Date.now() - started, total: raw.length, items };
  }

  if (mode === "documents") {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (q) params.set("q", q);
    const data = await client.request(base + "/documents?" + params, undefined, { timeoutMs: 5000 });
    const raw = Array.isArray(data?.items) ? data.items : [];
    return {
      mode, bank, ms: Date.now() - started,
      total: Number(data?.total) || raw.length, offset, limit,
      items: raw.map(item => ({
        id: typeof item?.id === "string" ? item.id : "",
        context: clip(item?.retain_params?.context || "", 180),
        textLength: Number(item?.text_length) || 0,
        memoryCount: Number(item?.memory_unit_count) || 0,
        tags: cleanTags(item?.tags),
        at: typeof item?.created_at === "string" ? item.created_at : ""
      }))
    };
  }

  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (q) params.set("q", q);
  if (TYPES.has(input.type)) params.set("type", input.type);
  const data = await client.request(base + "/memories/list?" + params, undefined, { timeoutMs: 5000 });
  const raw = Array.isArray(data?.items) ? data.items : [];
  return {
    mode: "list", bank, ms: Date.now() - started,
    total: Number(data?.total) || raw.length, offset, limit,
    items: raw.map(item => ({
      id: typeof item?.id === "string" ? item.id : "",
      text: clip(item?.text),
      type: typeof item?.fact_type === "string" ? item.fact_type : "",
      tags: cleanTags(item?.tags),
      context: clip(item?.context, 120),
      proofCount: Number(item?.proof_count) || 0,
      state: typeof item?.state === "string" ? item.state : "",
      at: typeof item?.mentioned_at === "string" ? item.mentioned_at : (typeof item?.date === "string" ? item.date : "")
    }))
  };
}
