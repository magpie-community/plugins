import { digest, sessionOf } from "./protocol.mjs";

function turnMetadata(body) {
  const value = body.client_metadata?.["x-codex-turn-metadata"];
  if (typeof value !== "string") return {};
  try { return JSON.parse(value); } catch { return {}; }
}

// Session identifies the conversation family. Thread/subagent identifies the
// actual engine inside it. A known child without an ID must never use main's key.
export function identityOf(body, ctx) {
  const metadata = turnMetadata(body);
  const session = sessionOf(body, ctx) || metadata.session_id || "";
  if (!session) return null;
  const thread = ctx.thread || body.client_metadata?.thread_id || metadata.thread_id || "";
  const subagent = ctx.subagent || (ctx.agent === "codex" && thread !== session ? thread : "");
  if (!subagent && (ctx.kind === "subagent" || metadata.thread_source === "subagent")) return null;
  return { session, thread: thread || session, subagent, role: subagent ? "subagent" : "main" };
}

export function counterKey(agent, identity, provider) {
  return digest(JSON.stringify([2, agent, identity.session, provider, identity.subagent || ""]));
}

export function clientOf(headers, body = {}) {
  const ua = headers.get("user-agent") || "";
  if (/claude-desktop|claude-desktop-3p/i.test(ua)) return "claude-desktop";
  if (/claude-cli\//i.test(ua)) return "claude";
  if (/codex/i.test(ua)) return "codex";
  // App-server clients choose their own User-Agent. Codex's native metadata
  // survives the gateway even when that name contains no reference to Codex.
  const metadata = body?.client_metadata;
  if (headers.has("x-codex-turn-metadata") ||
      metadata?.["x-codex-turn-metadata"] || metadata?.["x-codex-window-id"]) return "codex";
  return "";
}
