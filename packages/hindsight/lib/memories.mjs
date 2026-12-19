import { ApiError, Hindsight } from "./hindsight.mjs";
import { bankId } from "./config.mjs";

const TYPES = new Set(["world", "experience", "observation"]);
const MODES = new Set(["stats", "list", "documents", "recall", "memory", "document", "tags"]);
const MAX_LIMIT = 30;
const MAX_TEXT = 600;
const MAX_FULL_TEXT = 20000;
const ENTITY_ID = /^[a-zA-Z0-9._:@-]{1,128}$/;

function validBank(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") throw new ApiError("invalid");
  const bank = value.trim();
  if (!bank) return fallback;
  try {
    return bankId(bank, "bank");
  } catch {
    throw new ApiError("invalid");
  }
}

function validEntityId(value) {
  if (typeof value !== "string") throw new ApiError("invalid");
  const id = value.trim();
  if (!ENTITY_ID.test(id) || id === "." || id === "..") throw new ApiError("invalid");
  return id;
}

function clip(text, max = MAX_TEXT) {
  if (typeof text !== "string") return "";
  const trimmed = text.replace(/\u0000/g, "").trim();
  return trimmed.length > max ? trimmed.slice(0, max) + "…" : trimmed;
}

function clipFull(text, max = MAX_FULL_TEXT) {
  if (typeof text !== "string") return { text: "", truncated: false };
  const cleaned = text.replace(/\u0000/g, "").trim();
  if (cleaned.length > max) return { text: cleaned.slice(0, max), truncated: true };
  return { text: cleaned, truncated: false };
}

function cleanTags(tags) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const tag = raw.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (!tag || tag.length > 80) continue;
    if (!out.includes(tag)) out.push(tag);
    if (out.length >= 8) break;
  }
  return out;
}

function cleanTagFilter(tags) {
  if (tags === undefined || tags === null) return [];
  const list = Array.isArray(tags) ? tags : typeof tags === "string" ? tags.split(/[,，]/) : null;
  if (!list) return [];
  const out = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim();
    if (!tag || tag.length > 80 || /[\x00-\x1f\x7f]/.test(tag)) continue;
    if (!out.includes(tag)) out.push(tag);
    if (out.length >= 8) break;
  }
  return out;
}

function cleanEntities(value) {
  const list = Array.isArray(value) ? value
    : typeof value === "string" ? value.split(",")
    : [];
  const out = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const entry = raw.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (!entry || entry.length > 120) continue;
    if (!out.includes(entry)) out.push(entry);
    if (out.length >= 12) break;
  }
  return out;
}

function cleanScores(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const key of ["final", "reranker", "semantic", "keyword"]) {
    if (typeof value[key] === "number" && Number.isFinite(value[key])) out[key] = value[key];
  }
  return Object.keys(out).length ? out : null;
}

function cleanMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out = {};
  for (const [key, val] of Object.entries(value).slice(0, 24)) {
    if (typeof key !== "string" || key.length > 64 || /[\x00-\x1f\x7f]/.test(key)) continue;
    if (typeof val === "string") out[key] = val.replace(/\u0000/g, "").slice(0, 240);
    else if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
    else if (typeof val === "boolean") out[key] = val;
  }
  return out;
}

function cleanIdList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(v => typeof v === "string" && ENTITY_ID.test(v)).slice(0, 24);
}

function cleanDocumentFilter(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  return validEntityId(value);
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

  if (mode === "memory") {
    const id = validEntityId(input.id);
    const data = await client.request(base + "/memories/" + encodeURIComponent(id), undefined, { timeoutMs: 5000 });
    const full = clipFull(data?.text);
    return {
      mode, bank, ms: Date.now() - started,
      memory: {
        id: typeof data?.id === "string" ? data.id : id,
        text: full.text,
        truncated: full.truncated,
        context: clip(data?.context, 400),
        type: typeof data?.type === "string" ? data.type : (typeof data?.fact_type === "string" ? data.fact_type : ""),
        state: typeof data?.state === "string" ? data.state : "",
        invalidationReason: clip(data?.invalidation_reason, 300),
        entities: cleanEntities(data?.entities),
        tags: cleanTags(data?.tags),
        documentId: typeof data?.document_id === "string" ? data.document_id : "",
        at: typeof data?.mentioned_at === "string" ? data.mentioned_at : (typeof data?.date === "string" ? data.date : ""),
        editedAt: typeof data?.edited_at === "string" ? data.edited_at : "",
        consolidatedAt: typeof data?.consolidated_at === "string" ? data.consolidated_at : "",
        sourceMemoryIds: cleanIdList(data?.source_memory_ids ?? data?.source_fact_ids),
        metadata: cleanMetadata(data?.metadata)
      }
    };
  }

  if (mode === "document") {
    const id = validEntityId(input.id);
    const data = await client.request(base + "/documents/" + encodeURIComponent(id), undefined, { timeoutMs: 5000 });
    const full = clipFull(data?.original_text);
    return {
      mode, bank, ms: Date.now() - started,
      document: {
        id: typeof data?.id === "string" ? data.id : id,
        originalText: full.text,
        truncated: full.truncated,
        context: clip(data?.retain_params?.context || "", 400),
        tags: cleanTags(data?.tags),
        memoryUnitCount: Number(data?.memory_unit_count) || 0,
        nodesByFactType: data?.nodes_by_fact_type && typeof data.nodes_by_fact_type === "object" ? {
          world: Number(data.nodes_by_fact_type.world) || 0,
          experience: Number(data.nodes_by_fact_type.experience) || 0,
          observation: Number(data.nodes_by_fact_type.observation) || 0
        } : null,
        createdAt: typeof data?.created_at === "string" ? data.created_at : "",
        updatedAt: typeof data?.updated_at === "string" ? data.updated_at : "",
        metadata: cleanMetadata(data?.document_metadata ?? data?.metadata)
      }
    };
  }

  const limit = Math.min(mode === "tags" ? 50 : MAX_LIMIT, Math.max(1, Number.isInteger(input.limit) ? input.limit : (mode === "tags" ? 50 : 15)));
  const offset = Math.min(5000, Math.max(0, Number.isInteger(input.offset) ? input.offset : 0));
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 256) : "";
  const tags = cleanTagFilter(input.tags);

  if (mode === "tags") {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (q) params.set("q", q);
    const data = await client.request(base + "/tags?" + params, undefined, { timeoutMs: 5000 });
    const raw = Array.isArray(data?.items) ? data.items : [];
    return {
      mode, bank, ms: Date.now() - started,
      total: Number(data?.total) || raw.length,
      items: raw
        .filter(item => typeof item?.tag === "string" && item.tag.trim() && item.tag.length <= 80)
        .map(item => ({ tag: item.tag.replace(/[\x00-\x1f\x7f]/g, "").trim(), count: Number(item?.count) || 0 }))
    };
  }

  if (mode === "recall") {
    if (!q) return { mode, bank, ms: 0, total: 0, items: [] };
    const data = await client.request(base + "/memories/recall", {
      query: q,
      max_tokens: Math.min(4096, Math.max(128, config.recall_max_tokens || 1024)),
      budget: "low",
      include: { entities: null, chunks: null, source_facts: null },
      ...(tags.length ? { tags, tags_match: "any_strict" } : {})
    }, { timeoutMs: 8000 });
    const raw = Array.isArray(data?.results) ? data.results : [];
    const items = raw.slice(0, limit).map(item => ({
      id: typeof item?.id === "string" ? item.id : "",
      text: clip(item?.text),
      type: typeof item?.type === "string" ? item.type : (typeof item?.fact_type === "string" ? item.fact_type : ""),
      tags: cleanTags(item?.tags),
      context: clip(item?.context, 120),
      documentId: typeof item?.document_id === "string" ? item.document_id : "",
      entities: cleanEntities(item?.entities),
      at: typeof item?.occurred_start === "string" ? item.occurred_start : (typeof item?.mentioned_at === "string" ? item.mentioned_at : ""),
      score: typeof item?.score === "number" && Number.isFinite(item.score) ? item.score : null,
      scores: cleanScores(item?.scores)
    })).filter(item => item.text);
    return { mode, bank, ms: Date.now() - started, total: items.length, items };
  }

  if (mode === "documents") {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (q) params.set("q", q);
    if (tags.length) {
      for (const tag of tags) params.append("tags", tag);
      params.set("tags_match", "any_strict");
    }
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
  const documentId = cleanDocumentFilter(input.document_id ?? input.documentId);
  if (documentId) params.set("document_id", documentId);
  if (tags.length) {
    for (const tag of tags) params.append("tags", tag);
    params.set("tags_match", "any_strict");
  }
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
      documentId: typeof item?.document_id === "string" ? item.document_id : "",
      entities: cleanEntities(item?.entities),
      proofCount: Number(item?.proof_count) || 0,
      state: typeof item?.state === "string" ? item.state : "",
      at: typeof item?.mentioned_at === "string" ? item.mentioned_at : (typeof item?.date === "string" ? item.date : "")
    }))
  };
}
