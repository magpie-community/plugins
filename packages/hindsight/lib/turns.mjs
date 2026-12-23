import { createHash } from "node:crypto";
import { CLOSE, OPEN } from "./protocol.mjs";

function contents(body, protocol) {
  return protocol === "gemini" ? body.contents : protocol === "responses" ? body.input : body.messages;
}

export function turns(body, protocol) {
  if (protocol === "responses" && typeof body.input === "string") {
    return [{ index: 0, text: body.input, append: text => { body.input += "\n\n" + text; } }];
  }
  const list = contents(body, protocol);
  if (!Array.isArray(list)) return [];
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
  return out;
}

export function hasNewUserTurn(body, protocol, turn) {
  const list = contents(body, protocol);
  if (!Array.isArray(list)) return true;
  return list.slice(turn.index + 1).every(item =>
    (protocol === "chat" || (protocol === "responses" && (item?.type === undefined || item.type === "message"))) &&
    (item?.role === "developer" || item?.role === "system"));
}

export function turnKeys(all, previousResponse) {
  let prefix = "";
  return all.map((turn, index) => {
    const stableId = typeof turn.id === "string" && turn.id ? turn.id : null;
    const identity = stableId ?? (index === 0 ? previousResponse : prefix);
    const key = hash([identity, userText(turn.text)]);
    prefix = key;
    return key;
  });
}

export function userText(text) {
  if (typeof text !== "string") return "";
  const start = text.lastIndexOf(OPEN);
  if (start === -1) return text;
  const closeAt = text.indexOf(CLOSE, start + OPEN.length);
  if (closeAt === -1) return text;
  const before = text.slice(0, start).trimEnd();
  const after = text.slice(closeAt + CLOSE.length).trimStart();
  if (!after) return before;
  return before ? before + "\n\n" + after : after;
}

export const injected = turn => userText(turn.text) !== turn.text;
export const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function conversationIdentity(ctx, config) {
  return hash([ctx.origin, ctx.protocol, ctx.caller?.agent, ctx.caller?.name, ctx.agent,
    ctx.session, ctx.kind, ctx.cwd, config.hindsight_api, config.bank,
    config.recall_max_tokens, config.recall_budget, config.recall_types,
    config.recall_tags_match, config.recall_prefer_observations,
    config.injection_max_bytes, config.recall_tags]);
}

function estimateEntrySize(value) {
  if (!value || typeof value !== "object") return 256;
  let size = Buffer.byteLength(value.query ?? "") + Buffer.byteLength(value.text ?? "") + 256;
  if (Array.isArray(value.tools)) size += value.tools.length * 128;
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

  function sweepExpired(now) {
    for (const [convKey, conv] of conversations) {
      for (const [id, entry] of conv) {
        if (entry.expires <= now) remove(conv, id);
      }
      if (conv.size === 0 && conversations.size > 1) conversations.delete(convKey);
    }
  }

  return (ctx, config) => {
    const key = conversationIdentity(ctx, config);
    const cache = conversations.get(key) ?? new Map();
    conversations.delete(key);
    conversations.set(key, cache);

    function evict(protectId) {
      const now = clock();
      if (bytes > maxBytes || conversations.size > 64 || cache.size > 200) sweepExpired(now);
      while (cache.size > 200) {
        const oldest = cache.keys().next().value;
        if (oldest === protectId) break;
        remove(cache, oldest);
      }
      while (bytes > maxBytes || conversations.size > 64) {
        let evicted = false;
        for (const [oldKey, old] of conversations) {
          if (oldKey === key) continue;
          for (const id of old.keys()) remove(old, id);
          conversations.delete(oldKey);
          evicted = true;
          break;
        }
        if (!evicted) {
          // Only the current conversation remains: shed oldest entries inside it first.
          let shed = false;
          for (const id of cache.keys()) {
            if (id === protectId) continue;
            remove(cache, id);
            shed = true;
            break;
          }
          if (!shed) break;
        }
      }
    }
    evict();
    return {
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
        if (conversations.get(key) !== cache) {
          conversations.set(key, cache);
        }
        remove(cache, id);
        const size = estimateEntrySize(value);
        cache.set(id, { value, size, expires: clock() + ttl });
        bytes += size;
        evict(id);
      }
    };
  };
}

export function replay(all, keys, cache, currentBlock, budget) {
  let available = budget;
  for (const turn of all) {
    if (injected(turn)) available -= Buffer.byteLength(turn.text.slice(userText(turn.text).length));
  }
  let bytes = 0;
  for (let i = all.length - 1; i >= 0 && available > 0; i--) {
    const turn = all[i];
    if (injected(turn)) continue;
    const block = i === all.length - 1 ? currentBlock : cache?.get(keys[i])?.text;
    if (!block) continue;
    const size = Buffer.byteLength(block) + 2;
    if (size > available) continue;
    turn.append(block);
    available -= size;
    bytes += size;
  }
  return bytes;
}
