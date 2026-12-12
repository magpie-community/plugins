import { createHash } from "node:crypto";

export const CODEX_SUMMARY_PREFIX = "Another language model started to solve this problem and produced a summary of its thinking process.";
export const CLAUDE_SUMMARY_PREFIX = "This session is being continued from a previous conversation that ran out of context.";

export function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function texts(content) {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.filter(part => typeof part?.text === "string").map(part => part.text);
}

export function historyOf(body, protocol) {
  const history = protocol === "responses" ? body.input : body.messages;
  return Array.isArray(history) ? history : [];
}

export function isCompactionRequest(body, ctx) {
  if (ctx.path?.split("?")[0].endsWith("/compact")) return true;
  const history = historyOf(body, ctx.protocol);
  if (history.some(item => item.type === "compaction_trigger")) return true;
  if (texts(body.system).some(text => text.includes("You are a helpful AI assistant tasked with summarizing conversations."))) return true;
  if (texts(body.instructions).some(text => text.includes("You are a helpful AI assistant tasked with summarizing conversations."))) return true;
  const last = history.at(-1);
  if (last?.role !== "user") return false;
  return texts(last.content).some(text =>
    text.startsWith("You are performing a CONTEXT CHECKPOINT COMPACTION.") ||
    text.includes("Your task is to create a detailed summary of the conversation so far")
  );
}

// A short quotation can be useful to recognize compaction for bookkeeping.
// Switching providers sends history across an account boundary, so require
// Claude's native summary envelope on the current request for that decision.
export function isNativeClaudeSummary(body, protocol) {
  if (!["responses", "anthropic"].includes(protocol)) return false;
  const last = historyOf(body, protocol).at(-1);
  if (last?.role !== "user") return false;
  const dedicatedSystem = texts(body.system ?? body.instructions).some(s => s.startsWith("You are a helpful AI assistant tasked with summarizing conversations."));
  return texts(last.content).some(s => s.includes("Your task is to create a detailed summary of the conversation so far") &&
    (dedicatedSystem || (s.startsWith("CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.") && s.includes("REMINDER: Do NOT call any tools.") && s.includes("<summary>"))));
}

export function checkpointStateOf(history) {
  let checkpoint = "", checkpointIndex = -1;
  for (const [index, item] of history.entries()) {
    if (item.type === "compaction" || item.type === "compaction_summary") {
      checkpoint = digest(JSON.stringify([item.id, item.encrypted_content, item.content]));
      checkpointIndex = index;
    }
    if (item.role !== "user") continue;
    for (const text of texts(item.content)) {
      if (text.startsWith(CODEX_SUMMARY_PREFIX) || text.startsWith(CLAUDE_SUMMARY_PREFIX)) {
        checkpoint = digest(text);
        checkpointIndex = index;
      }
    }
  }
  return { checkpoint, checkpointItems: history.length - checkpointIndex - 1 };
}

export function checkpointOf(history) { return checkpointStateOf(history).checkpoint; }

export function sessionOf(body, ctx) {
  if (ctx.session) return String(ctx.session);
  // Codex's standalone compaction can omit the normal session header.
  // Its explicit conversation metadata still identifies the same thread.
  if (ctx.agent === "codex") {
    const session = body.client_metadata?.session_id || body.client_metadata?.thread_id;
    if (session) return String(session);
  }
  if (body.metadata?.session_id) return String(body.metadata.session_id);
  const user = body.metadata?.user_id;
  if (typeof user !== "string") return "";
  if (user.startsWith("{")) {
    try { return JSON.parse(user).session_id || ""; }
    catch { return ""; }
  }
  // Older Claude Code used user_<device>_account_<id>_session_<uuid>.
  return /_session_([\w-]+)$/.exec(user)?.[1] || "";
}

