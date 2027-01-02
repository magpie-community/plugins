import { ApiError, Hindsight } from "./hindsight.mjs";
import { bankId } from "./config.mjs";

const TYPES = new Set(["world", "experience", "observation"]);
const BUDGETS = new Set(["low", "mid", "high"]);
const TAGS_MATCH = new Set(["any_strict", "all_strict", "any", "all", "exact"]);
const MODES = new Set([
  "stats", "list", "documents", "recall", "reflect", "memory", "document",
  "tags", "mental-models", "directives", "pages", "page", "operations", "profile",
  "sessions", "session-activity"
]);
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

// Provider exceptions may quote a prompt, endpoint or credential. Only send
// a category to the workbench, even for a previously failed operation.
function operationError(detail) {
  if (!detail) return "";
  const message = typeof detail === "string" ? detail : "";
  if (/\b(?:401|403|unauthorized|forbidden|AuthenticationError)\b|invalid api key/i.test(message)) return "授权失败，请检查模型或服务凭据及访问权限。";
  if (/\b(?:429|quota)\b|rate.?limit/i.test(message)) return "请求受限，请检查配额或稍后重试。";
  if (/timed? ?out|\b(?:408|504)\b/i.test(message)) return "任务超时，请检查服务连通性。";
  return "请按任务 ID 检查服务端日志。";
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
  if (!list) throw new ApiError("invalid");
  const out = [];
  for (const raw of list) {
    if (typeof raw !== "string") throw new ApiError("invalid");
    const tag = raw.trim();
    if (!tag) continue;
    if (tag.length > 80 || /[\x00-\x1f\x7f]/.test(tag)) throw new ApiError("invalid");
    if (!out.includes(tag)) out.push(tag);
    if (out.length > 16) throw new ApiError("invalid");
  }
  return out;
}

function addTags(params, tags, match, simple = false) {
  for (const tag of tags) params.append("tags", tag);
  // Models and directives accept only any/all/exact, including global directives.
  if (tags.length || match === "exact") params.set("tags_match", simple ? match.replace(/_strict$/, "") : match);
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const timestamp = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) &&
  Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : "";

async function sessionData(client, base, input, { mode, bank, started, q, limit, offset }) {
  const result = () => ({ mode, bank, ms: Date.now() - started });
  const params = new URLSearchParams();
  for (const key of ["start_date", "end_date"]) {
    if (input[key] == null || input[key] === "") continue;
    const date = timestamp(input[key]);
    if (!date) throw new ApiError("invalid");
    params.set(key, date);
  }
  if (params.has("start_date") && params.has("end_date") && params.get("start_date") >= params.get("end_date"))
    throw new ApiError("invalid");
  const get = path => client.request(path, undefined, { timeoutMs: 5000 });
  try {
    if (mode === "sessions") {
      if (q) params.set("q", q);
      params.set("limit", String(limit));
      params.set("offset", String(offset));
      const data = await get(base + "/sessions?" + params);
      if (!Array.isArray(data?.items)) throw new ApiError("invalid");
      const items = data.items.slice(0, limit).map(item => ({
        id: clip(item?.session_id, 256),
        messageCount: count(item?.message_count), checkedCount: count(item?.checked_count),
        thoughtCount: count(item?.thought_count), turnCount: count(item?.turn_count),
        savedTurnCount: count(item?.saved_turn_count), unsavedTurnCount: count(item?.unsaved_turn_count),
        checking: item?.checking === true, createdAt: timestamp(item?.created_at), at: timestamp(item?.last_event_at)
      }));
      return { ...result(), total: count(data.total ?? items.length), limit, offset, items,
        totals: { thoughtCount: count(data.totals?.thought_count) } };
    }

    const role = input.role ?? "user";
    const bucket = input.bucket_minutes ?? 5;
    if (!["user", "assistant", "tool", "any"].includes(role) ||
        !Number.isInteger(bucket) || bucket < 1 || bucket > 60) throw new ApiError("invalid");
    params.set("role", role);
    params.set("bucket_minutes", String(bucket));
    if (input.session_id != null && input.session_id !== "") {
      const id = input.session_id;
      if (typeof id !== "string" || !id.trim() || id.length > 256 || /[\x00-\x1f\x7f]/.test(id))
        throw new ApiError("invalid");
      params.set("session_id", id);
    }
    // In 1.3 the same URL can return details for a session named "activity".
    // Never probe this route before verifying it is an aggregate endpoint.
    const version = await get("/version");
    const match = /^v?(\d+)\.(\d+)\./.exec(version?.api_version);
    if (!match || Number(match[1]) < 1 || (Number(match[1]) === 1 && Number(match[2]) < 4) ||
        version?.features?.sessions === false) return { ...result(), unsupported: true };
    const data = await get(base + "/sessions/activity?" + params);
    if (!Array.isArray(data?.turns) || !Array.isArray(data.thoughts) ||
        !Number.isInteger(data.bucket_minutes) || data.bucket_minutes < 1 || data.bucket_minutes > 60)
      throw new ApiError("invalid");
    const point = row => ({ at: timestamp(row?.at), count: count(row?.count) });
    const verdicts = ["used", "known", "all_clear", "outdated"];
    return { ...result(), bucketMinutes: data.bucket_minutes,
      turns: data.turns.map(point).filter(row => row.at),
      thoughts: data.thoughts.map(row => ({ ...point(row),
        verdict: verdicts.includes(row?.verdict) ? row.verdict : null })).filter(row => row.at) };
  } catch (error) {
    if (error instanceof ApiError && ["not-found", "method-not-allowed"].includes(error.code))
      return { ...result(), unsupported: true };
    throw error;
  }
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

function cleanTypesFilter(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,，]/) : [];
  return [...new Set(list.map(v => String(v).trim()).filter(v => TYPES.has(v)))];
}

function flattenPages(nodes, prefix = "", out = []) {
  if (!Array.isArray(nodes)) return out;
  for (const node of nodes) {
    if (!node || typeof node !== "object" || out.length >= 200) continue;
    const name = clip(node.name || node.id, 120);
    const path = prefix ? prefix + " / " + name : name;
    if (node.kind === "page") {
      out.push({
        id: typeof node.id === "string" ? node.id : "",
        name,
        path,
        description: clip(node.description || "", 240),
        tags: cleanTags(node.tags),
        isStale: node.is_stale === true,
        mentalModelId: typeof node.mental_model_id === "string" ? node.mental_model_id : "",
        at: typeof node.timestamp === "string" ? node.timestamp : ""
      });
    }
    if (Array.isArray(node.children) && node.children.length) flattenPages(node.children, path, out);
  }
  return out;
}

export async function browseMemories(config, input = {}, { fetcher = fetch } = {}) {
  const mode = MODES.has(input.mode) ? input.mode : "list";
  const bank = validBank(input.bank, config.bank);
  const client = new Hindsight({ ...config, bank }, fetcher);
  const base = "/v1/default/banks/" + encodeURIComponent(bank);
  const started = Date.now();
  const maxLimit = mode === "tags" ? 50 : MAX_LIMIT;
  const limit = Math.min(maxLimit, Math.max(1, Number.isInteger(input.limit) ? input.limit : (mode === "tags" ? 50 : 15)));
  const offset = Math.min(5000, Math.max(0, Number.isInteger(input.offset) ? input.offset : 0));
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 256) : "";
  const pagination = () => new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (mode === "sessions" || mode === "session-activity") {
    return sessionData(client, base, input, { mode, bank, started, q, limit, offset });
  }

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

  if (mode === "profile") {
    const data = await client.request(base + "/config", undefined, { timeoutMs: 4000 });
    const cfg = data?.config && typeof data.config === "object" ? data.config : {};
    return {
      mode, bank, ms: Date.now() - started,
      profile: {
        mission: clip(cfg.reflect_mission || "", 800),
        skepticism: Number.isFinite(cfg.disposition_skepticism) ? cfg.disposition_skepticism : null,
        literalism: Number.isFinite(cfg.disposition_literalism) ? cfg.disposition_literalism : null,
        empathy: Number.isFinite(cfg.disposition_empathy) ? cfg.disposition_empathy : null,
        reranking: typeof cfg.enable_reranking === "boolean" ? cfg.enable_reranking : null,
        graphRetrieval: typeof cfg.enable_graph_retrieval === "boolean" ? cfg.enable_graph_retrieval : null
      }
    };
  }

  const tags = cleanTagFilter(input.tags);
  const tagsMatch = TAGS_MATCH.has(input.tags_match) ? input.tags_match : (config.recall_tags_match || "any_strict");
  if (mode === "mental-models") {
    const params = pagination();
    params.set("detail", "content");
    addTags(params, tags, tagsMatch, true);
    const data = await client.request(base + "/mental-models?" + params, undefined, { timeoutMs: 5000 });
    const raw = Array.isArray(data?.items) ? data.items : [];
    const items = raw.slice(0, limit).map(item => ({
      id: typeof item?.id === "string" ? item.id : "",
      name: clip(item?.name || item?.id || "", 120),
      sourceQuery: clip(item?.source_query || "", 240),
      content: clip(item?.content || "", MAX_TEXT),
      tags: cleanTags(item?.tags),
      isStale: item?.is_stale === true,
      isPage: item?.is_page === true || item?.is_knowledge_page === true,
      at: typeof item?.last_refreshed_at === "string" ? item.last_refreshed_at : (typeof item?.created_at === "string" ? item.created_at : "")
    }));
    return { mode, bank, ms: Date.now() - started, total: count(data?.total ?? items.length), limit, offset, items };
  }

  if (mode === "directives") {
    const params = pagination();
    addTags(params, tags, tagsMatch, true);
    const data = await client.request(base + "/directives?" + params, undefined, { timeoutMs: 5000 });
    const raw = Array.isArray(data?.items) ? data.items : [];
    const items = raw.slice(0, limit).map(item => ({
      id: typeof item?.id === "string" ? item.id : "",
      name: clip(item?.name || item?.id || "", 120),
      content: clip(item?.content || "", MAX_TEXT),
      priority: Number.isFinite(item?.priority) ? item.priority : 0,
      isActive: item?.is_active !== false,
      tags: cleanTags(item?.tags),
      at: typeof item?.updated_at === "string" ? item.updated_at : (typeof item?.created_at === "string" ? item.created_at : "")
    }));
    return { mode, bank, ms: Date.now() - started, total: count(data?.total ?? items.length), limit, offset, items };
  }

  if (mode === "pages") {
    const params = new URLSearchParams();
    addTags(params, tags, tagsMatch);
    const data = await client.request(base + "/pages/tree" + (params.size ? "?" + params : ""), undefined, { timeoutMs: 5000 });
    const all = flattenPages(data?.roots);
    const qLower = q.toLowerCase();
    const filtered = qLower
      ? all.filter(p => (p.name + " " + p.path + " " + p.description).toLowerCase().includes(qLower))
      : all;
    return { mode, bank, ms: Date.now() - started, total: filtered.length, limit, offset, items: filtered.slice(offset, offset + limit) };
  }

  if (mode === "page") {
    const id = validEntityId(input.id);
    const data = await client.request(base + "/pages/" + encodeURIComponent(id), undefined, { timeoutMs: 5000 });
    const full = clipFull(data?.body ?? data?.markdown ?? "");
    return {
      mode, bank, ms: Date.now() - started,
      page: {
        id: typeof data?.id === "string" ? data.id : id,
        name: clip(data?.name || id, 160),
        description: clip(data?.description || "", 400),
        text: full.text,
        truncated: full.truncated,
        tags: cleanTags(data?.tags),
        at: typeof data?.timestamp === "string" ? data.timestamp : ""
      }
    };
  }

  if (mode === "operations") {
    const params = pagination();
    const data = await client.request(base + "/operations?" + params, undefined, { timeoutMs: 5000 });
    const raw = Array.isArray(data?.operations) ? data.operations : (Array.isArray(data?.items) ? data.items : []);
    const items = raw.slice(0, limit).map(op => ({
      id: typeof op?.id === "string" ? op.id : (typeof op?.operation_id === "string" ? op.operation_id : ""),
      type: typeof op?.operation_type === "string" ? op.operation_type : (typeof op?.task_type === "string" ? op.task_type : ""),
      status: typeof op?.status === "string" ? op.status : "",
      itemsCount: Number(op?.items_count) || 0,
      documentId: typeof op?.document_id === "string" ? op.document_id : "",
      mentalModelId: typeof op?.mental_model_id === "string" ? op.mental_model_id : "",
      error: operationError(op?.error_message || op?.error),
      at: typeof op?.updated_at === "string" ? op.updated_at : (typeof op?.created_at === "string" ? op.created_at : "")
    }));
    return {
      mode, bank, ms: Date.now() - started,
      total: Number(data?.total) || items.length, offset, limit, items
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

  if (mode === "tags") {
    const params = pagination();
    if (q) params.set("q", q);
    const data = await client.request(base + "/tags?" + params, undefined, { timeoutMs: 5000 });
    const raw = Array.isArray(data?.items) ? data.items : [];
    return {
      mode, bank, ms: Date.now() - started,
      total: Number(data?.total) || raw.length, limit, offset,
      items: raw.slice(0, limit)
        .filter(item => typeof item?.tag === "string" && item.tag.trim() && item.tag.length <= 80)
        .map(item => ({ tag: item.tag.replace(/[\x00-\x1f\x7f]/g, "").trim(), count: Number(item?.count) || 0 }))
    };
  }

  if (mode === "recall") {
    if (!q) return { mode, bank, ms: 0, total: 0, items: [] };
    const budget = BUDGETS.has(input.budget) ? input.budget : (config.recall_budget || "low");
    const types = cleanTypesFilter(input.types ?? (TYPES.has(input.type) ? [input.type] : []));
    const preferObservations = input.prefer_observations === true;
    const data = await client.request(base + "/memories/recall", {
      query: q,
      max_tokens: Math.min(4096, Math.max(128, config.recall_max_tokens || 1024)),
      budget,
      include: { entities: null, chunks: null, source_facts: null },
      ...(types.length ? { types } : {}),
      ...(preferObservations ? { prefer_observations: true } : {}),
      ...(tags.length ? { tags, tags_match: tagsMatch } : tagsMatch === "exact" ? { tags_match: "exact" } : {})
    }, { timeoutMs: 10000 });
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
    return { mode, bank, budget, ms: Date.now() - started, total: items.length, items };
  }

  if (mode === "reflect") {
    if (!q) return { mode, bank, ms: 0, text: "", abstained: false, basedOn: null };
    const budget = input.budget === "mid" ? "mid" : "low";
    const data = await client.request(base + "/reflect", {
      query: q,
      budget,
      max_tokens: Math.min(2048, Math.max(256, config.recall_max_tokens || 1024)),
      ...(tags.length ? { tags, tags_match: tagsMatch } : tagsMatch === "exact" ? { tags_match: "exact" } : {})
    }, { timeoutMs: 30000 });
    const full = clipFull(data?.text || "");
    const basedOn = data?.based_on && typeof data.based_on === "object" ? {
      memories: Array.isArray(data.based_on.memories) ? data.based_on.memories.length : 0,
      mentalModels: Array.isArray(data.based_on.mental_models) ? data.based_on.mental_models.length : 0,
      directives: Array.isArray(data.based_on.directives) ? data.based_on.directives.length : 0
    } : null;
    return {
      mode, bank, budget, ms: Date.now() - started,
      text: full.text, truncated: full.truncated,
      abstained: data?.abstained === true,
      basedOn
    };
  }

  const params = pagination();
  if (q) params.set("q", q);
  addTags(params, tags, tagsMatch);
  if (mode === "documents") {
    const data = await client.request(base + "/documents?" + params, undefined, { timeoutMs: 5000 });
    const raw = Array.isArray(data?.items) ? data.items : [];
    return {
      mode, bank, ms: Date.now() - started,
      total: Number(data?.total) || raw.length, offset, limit,
      items: raw.slice(0, limit).map(item => ({
        id: typeof item?.id === "string" ? item.id : "",
        context: clip(item?.retain_params?.context || "", 180),
        textLength: Number(item?.text_length) || 0,
        memoryCount: Number(item?.memory_unit_count) || 0,
        tags: cleanTags(item?.tags),
        at: typeof item?.created_at === "string" ? item.created_at : ""
      }))
    };
  }

  if (TYPES.has(input.type)) params.set("type", input.type);
  const documentId = cleanDocumentFilter(input.document_id ?? input.documentId);
  if (documentId) params.set("document_id", documentId);
  const data = await client.request(base + "/memories/list?" + params, undefined, { timeoutMs: 5000 });
  const raw = Array.isArray(data?.items) ? data.items : [];
  return {
    mode: "list", bank, ms: Date.now() - started,
    total: Number(data?.total) || raw.length, offset, limit,
    items: raw.slice(0, limit).map(item => ({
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
