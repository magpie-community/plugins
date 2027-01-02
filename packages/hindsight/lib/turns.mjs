import crypto from "node:crypto";
import { CLOSE, MEMORY_HEADER } from "./protocol.mjs";

function contents(body, protocol) {
  return protocol === "gemini" ? body.contents : protocol === "responses" ? body.input : body.messages;
}

export function turns(body, protocol) {
  if (protocol === "responses" && typeof body.input === "string") {
    return [{ index: 0, text: body.input, append: text => { body.input += "\n\n" + text; } }];
  }
  const list = contents(body, protocol);
  if (!Array.isArray(list)) return [];
  // Responses may preserve old user items before an opaque compaction item.
  // They already belong to the summarized prefix and must stay byte-identical.
  const boundary = protocol === "responses" ? list.findLastIndex(item => item?.type === "compaction") : -1;
  const out = [];
  list.forEach((msg, index) => {
    if (!msg || typeof msg !== "object") return;
    if (protocol === "responses" && msg.type !== undefined && msg.type !== "message") return;
    if (msg.role !== "user") return;
    const key = protocol === "gemini" ? "parts" : "content";
    if (typeof msg[key] === "string") {
      out.push({ index, id: msg.id, text: msg[key], append: text => { msg[key] += "\n\n" + text; } });
      return;
    }
    if (!Array.isArray(msg[key])) return;
    const content = msg[key].filter(p => p && (protocol === "gemini" ? !p.functionResponse : p.type !== "tool_result"));
    if (!content.length) return;
    const parts = content.filter(p => typeof p.text === "string" &&
      (protocol === "gemini" ? p.thought !== true : p.type === "text" || p.type === "input_text"));
    out.push({
      index,
      id: msg.id,
      text: parts.map(p => p.text).join("\n"),
      append: text => msg[key].push(protocol === "gemini" ? { text }
        : { type: protocol === "responses" ? "input_text" : "text", text })
    });
  });
  if (boundary >= 0 && out.length) {
    const item = list[boundary];
    const first = out.findIndex(turn => turn.index > boundary);
    if (first === -1) return [];
    const preserved = out.splice(0, first).filter(injected);
    if (preserved.length) out[0].preserved = preserved;
    out[0].compaction = hash(["compaction", item.id, item.encrypted_content]);
  }
  return out;
}

// Only the most recent call batch matters. Keep missing IDs in the result:
// a valid sibling must not hide an unverified parallel result.
export function latestToolIds(body, protocol, turn) {
  const list = contents(body, protocol);
  const ids = [];
  if (!Array.isArray(list)) return ids;
  for (let i = list.length - 1; i > turn.index; i--) {
    const msg = list[i];
    if (msg?.role === "assistant" || msg?.role === "model") break;
    if (protocol === "chat" && msg?.role === "tool") ids.push(msg.tool_call_id);
    if (protocol === "responses") {
      if (["function_call", "custom_tool_call", "computer_call", "mcp_approval_request"].includes(msg?.type)) break;
      if (["function_call_output", "custom_tool_call_output", "computer_call_output"].includes(msg?.type)) ids.push(msg.call_id);
      if (msg?.type === "mcp_approval_response") ids.push(msg.approval_request_id);
    }
    if (protocol === "anthropic" && Array.isArray(msg?.content)) {
      for (const part of msg.content) {
        if (part?.type === "tool_result") ids.push(part.tool_use_id);
        if (ids.length > 64) return ids;
      }
    }
    if (protocol === "gemini" && Array.isArray(msg?.parts)) {
      for (const part of msg.parts) {
        if (part?.functionResponse) ids.push(part.functionResponse.id);
        if (ids.length > 64) return ids;
      }
    }
    if (ids.length > 64) break;
  }
  return ids;
}

export function hasNewUserTurn(body, protocol, turn) {
  const list = contents(body, protocol);
  if (!Array.isArray(list)) return true;
  return list.slice(turn.index + 1).every(item =>
    (protocol === "chat" || (protocol === "responses" && (item?.type === undefined || item.type === "message"))) &&
    (item?.role === "developer" || item?.role === "system"));
}

// A history middleware may collapse blank lines and strip trailing spaces
// after the first assistant reply. Normalize lookup identity only. Never
// send this representation to the model or to the retain endpoint.
export function historyText(value) {
  if (!/[\t ](?:[\n\r\u2028\u2029]|$)|\n{3}/.test(value)) return value;
  // Match only the start of a whitespace run, keeping long indents linear.
  return value.replace(/(?<![\t ])[\t ]+(?=[\n\r\u2028\u2029]|$)/g, "").replace(/\n{3,}/g, "\n\n");
}

export function turnKeys(all, previousResponse, cache) {
  // A single bounded snapshot for stable prefixes. Never retain the prompts.
  const count = Math.min(192, all.length - all.length % 16);
  const keys = [];
  let digest;
  if (cache && count) {
    const parts = [previousResponse, all[0].compaction];
    let length = 0;
    for (let i = 0; i < count; i++) {
      const { id, text } = all[i];
      length += text.length + (typeof id === "string" ? id.length : 0);
      if (length > 65536) break;
      parts.push(typeof id === "string" ? id : null, text);
    }
    if (length <= 65536) {
      digest = hash(parts);
      const snapshot = cache.get("prefix");
      if (digest === snapshot?.digest) keys.push(...snapshot.keys);
    }
  }
  for (let i = keys.length; i < all.length; i++) {
    const turn = all[i];
    const identity = typeof turn.id === "string" && turn.id ? turn.id
      : i ? keys[i - 1] : turn.compaction ?? previousResponse;
    keys.push(hash([identity, historyText(userText(turn.text))]));
    if (digest && keys.length === count) cache.set("prefix", { digest, keys: keys.slice() });
  }
  return keys;
}

const CRLF_HEADER = MEMORY_HEADER.replaceAll("\n", "\r\n");
const canonicalHeaders = text => text.includes(CRLF_HEADER) ? text.replaceAll(CRLF_HEADER, MEMORY_HEADER) : text;

export function userText(text) {
  if (typeof text !== "string") return "";
  text = canonicalHeaders(text);
  // Only the gateway's own header identifies a block. Users may discuss
  // the tags literally, including before or after an actual injection.
  let start = text.indexOf(MEMORY_HEADER);
  if (start === -1) return text;
  const parts = [];
  let offset = 0;
  while (start !== -1) {
    const before = text.slice(offset, start).trimEnd();
    if (before) parts.push(offset ? before.trimStart() : before);
    const end = text.indexOf(CLOSE, start + MEMORY_HEADER.length);
    // A length-limited host query can end partway through recalled material.
    if (end === -1) return parts.join("\n\n");
    offset = end + CLOSE.length;
    start = text.indexOf(MEMORY_HEADER, offset);
  }
  const after = text.slice(offset).trimStart();
  if (after) parts.push(after);
  return parts.join("\n\n");
}

export const injected = turn => turn.text.includes(MEMORY_HEADER) || turn.text.includes(CRLF_HEADER);
export const hash = typeof crypto.hash === "function"
  ? value => crypto.hash("sha256", JSON.stringify(value), "hex")
  : value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function conversationIdentity(ctx, config) {
  return hash([ctx.origin, ctx.protocol, ctx.caller?.agent, ctx.caller?.name, ctx.agent,
    ctx.session, ctx.kind, ctx.cwd, config.hindsight_api, config.bank,
    config.recall_max_tokens, config.recall_budget, config.recall_types,
    config.recall_tags_match, config.recall_prefer_observations,
    config.injection_max_bytes, config.recall_tags, ...(config.api_key ? [config.api_key] : [])]);
}

function estimateEntrySize(id, value) {
  // The base allowance covers a normal digest key. Incremental response
  // and tool identifiers are supplied by the provider and can be much longer.
  let size = 256 + (typeof id === "string" ? Math.max(0, Buffer.byteLength(id) - 64) : 0);
  if (!value || typeof value !== "object") return size;
  size += Buffer.byteLength(value.query ?? "") + Buffer.byteLength(value.text ?? "");
  if (value.fingerprint) size += 128;
  if (id === "prefix" && Array.isArray(value.keys)) size += 144 * value.keys.length;
  if (Array.isArray(value.tools)) {
    for (const tool of value.tools) {
      size += 128;
      for (const field of [tool?.type, tool?.id, tool?.call_id]) {
        if (field == null) continue;
        if (typeof field !== "string") return Infinity;
        size += Buffer.byteLength(field);
      }
    }
  }
  return size;
}

// Keep both access patterns bounded. An expiry check also covers idle sessions
// where the hook host stays alive while its cache receives no traffic.
export function createConversationStore({ maxBytes = 8 * 1024 * 1024, clock = Date.now } = {}) {
  const conversations = new Map();
  let bytes = 0;

  function remove(cache, id) {
    const entry = cache.get(id);
    if (!entry) return;
    bytes = Math.max(0, bytes - entry.size);
    cache.delete(id);
  }

  let nextExpiry = Infinity;
  function sweepExpired(now, active) {
    nextExpiry = Infinity;
    for (const [convKey, conv] of conversations) {
      for (const [id, entry] of conv) {
        if (entry.expires <= now) remove(conv, id);
        else nextExpiry = Math.min(nextExpiry, entry.expires);
      }
      if (conv.size === 0 && conv !== active) conversations.delete(convKey);
    }
  }

  return (ctx, config) => {
    const key = conversationIdentity(ctx, config);
    let cache = conversations.get(key);
    if (!cache) {
      cache = new Map();
      if (ctx.session) {
        cache.session = conversationIdentity(ctx, {});
        for (const other of conversations.values()) {
          if (other.session === cache.session) other.sharedSession = cache.sharedSession = true;
        }
      }
    }
    conversations.delete(key);
    conversations.set(key, cache);

    function evict(now) {
      if (bytes <= maxBytes && conversations.size <= 64 && cache.size <= 200) return;
      // An early scan is harmless if the earliest item was replaced. Never
      // evict a live item while an expired one could free the needed space.
      if (now >= nextExpiry) sweepExpired(now, cache);
      if (bytes > maxBytes || cache.size > 200) remove(cache, "prefix");
      while (cache.size > 200) remove(cache, cache.keys().next().value);
      while (bytes > maxBytes || conversations.size > 64) {
        const keys = conversations.keys();
        const first = keys.next().value;
        const victim = first === key ? keys.next().value : first;
        // New entries are last in insertion order and fit by themselves.
        if (victim === undefined) remove(cache, cache.keys().next().value);
        else {
          const old = conversations.get(victim);
          for (const id of old.keys()) remove(old, id);
          conversations.delete(victim);
        }
      }
    }
    if (conversations.size > 64) evict(clock());
    return {
      get sharedSession() { return cache.sharedSession; },
      // Only legacy continuations without a usable tool link reach this path.
      hasOtherTurn(key, fingerprint) {
        const now = clock();
        for (const [id, entry] of cache) {
          if (id !== key && entry.expires > now && entry.value?.fingerprint === fingerprint) return true;
        }
        return false;
      },
      get(id) {
        const entry = cache.get(id);
        if (!entry) return undefined;
        if (entry.expires > clock()) {
          // Refresh LRU order on read.
          cache.delete(id);
          cache.set(id, entry);
          return entry.value;
        }
        remove(cache, id);
        return undefined;
      },
      delete(id) { remove(cache, id); },
      set(id, value, ttl = 30 * 60 * 1000) {
        // A late completion must not replace a newer cache for this session.
        if (conversations.get(key) !== cache) return;
        remove(cache, id);
        const size = estimateEntrySize(id, value);
        if (size > maxBytes) return;
        // A speculative speed-up must not evict an active conversation.
        if (id === "prefix" && (bytes + size > maxBytes || cache.size >= 200)) return;
        const now = clock(), expires = now + ttl;
        nextExpiry = Math.min(nextExpiry, expires);
        cache.set(id, { value, size, expires });
        bytes += size;
        evict(now);
      }
    };
  };
}

export function replay(all, keys, cache, currentBlock, budget, maxBlocks = 8) {
  let available = budget;
  let slots = maxBlocks;
  const visible = all[0]?.preserved ? all[0].preserved.concat(all) : all;
  for (const turn of visible) {
    if (!injected(turn)) continue;
    slots -= canonicalHeaders(turn.text).split(MEMORY_HEADER).length - 1;
    available -= Buffer.byteLength(turn.text) - Buffer.byteLength(userText(turn.text));
  }
  if (slots <= 0 || available <= 0) return 0;
  const last = all.length - 1;
  const selected = [];
  let bytes = 0;
  for (let i = last; i >= 0; i--) {
    const turn = all[i];
    const entry = cache?.get(keys[i]);
    if (i !== last && entry?.ambiguousHistory) break;
    const block = i === last ? currentBlock : entry?.text;
    if (block && !injected(turn)) {
      const size = Buffer.byteLength(block) + 2;
      if (selected.length >= slots || bytes + size > available) {
        // Start a fresh batch on overflow. Sliding by one would rewrite the
        // beginning of the prompt on every subsequent request.
        if (selected[0]?.turn === all[last]) {
          const current = cache?.get(keys[last]);
          if (current?.text === currentBlock) current.startsBatch = true;
          selected.length = 1;
          bytes = selected[0].size;
        }
        break;
      }
      selected.push({ turn, block, size });
      bytes += size;
    }
    if (!cache || entry?.startsBatch) break;
  }
  for (const { turn, block } of selected) turn.append(block);
  return bytes;
}
