import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { deriveTitle } from "./title-policy.mjs";
import { updateSnapshot } from "./snapshot.mjs";

const pageDirectory = fileURLToPath(new URL("./page/", import.meta.url));
const allowedOrigins = new Set(["local", "magpie-key"]);
const titleSchema = /^(?:thread_title|generate_session_title|session_title)$/i;
let lastEvent = 0;

function validId(value) {
  return typeof value === "string" && value.trim() && Buffer.byteLength(value) <= 512;
}

function sessionIdentity(ctx, body) {
  const agent = ctx.caller?.agent || ctx.agent;
  if (typeof agent !== "string" || !/^[\w.-]{1,64}$/.test(agent)) return null;
  const meta = body?.client_metadata;
  const thread = meta?.thread_id;
  const parent = meta?.parent_thread_id || meta?.["x-codex-parent-thread-id"];
  const sub = ctx.subagentId || ctx.subagent?.id || (typeof ctx.subagent === "string" && ctx.subagent)
    || meta?.subagent_id || body?.metadata?.subagent_id;
  const nested = ctx.kind === "subagent" || ctx.subagent === true || sub || parent || meta?.["x-openai-subagent"];
  const session = ctx.session || thread || body?.metadata?.session_id;
  if (!validId(session)) return null;
  const slug = agent.toLowerCase();
  let components = [slug, session]; // Keep 0.2.0 root keys stable.
  if (nested) {
    if (ctx.options?.includeSubagents === false) return null;
    // Multiple workers can share a parent session. Neither role nor prompt is
    // a stable identity. Never let an ambiguous child update the root row.
    const child = sub || thread || (parent && session !== parent && session);
    if (!validId(child) || (parent && (!validId(parent) || parent === child))) return null;
    components = [slug, parent || session, "subagent", child];
  }
  const key = createHash("sha256").update(JSON.stringify(components)).digest("hex");
  return { agent: slug, key, kind: nested ? "subagent" : "main" };
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function texts(parts, type) {
  return list(parts).filter((part) => part?.type === type).map((part) => part.text).join("\n");
}

export function replyOutcome(reply, protocol, success) {
  if (!success || !reply || reply.error) return { phase: "failed" };
  if (protocol === "anthropic") {
    const tool = ["tool_use", "pause_turn"].includes(reply.stop_reason)
      || list(reply.content).some((part) => part?.type === "tool_use");
    if (tool) return { phase: "working" };
    return {
      phase: ["end_turn", "stop_sequence"].includes(reply.stop_reason) ? "final" : "failed",
      text: texts(reply.content, "text"),
    };
  }
  if (protocol === "responses") {
    const output = list(reply.output);
    const tool = output.some((part) => ["function_call", "custom_tool_call", "mcp_approval_request"].includes(part?.type));
    if (tool) return { phase: "working" };
    const messages = output.filter((part) => part?.type === "message" && part.role === "assistant");
    return {
      phase: reply.status === "completed" ? "final" : "failed",
      text: messages.map((part) => texts(part.content, "output_text")).join("\n"),
    };
  }
  if (protocol === "gemini") {
    const choice = list(reply.candidates)[0];
    const parts = list(choice?.content?.parts);
    if (parts.some((part) => part?.functionCall)) return { phase: "working" };
    return {
      phase: choice?.finishReason === "STOP" ? "final" : "failed",
      text: parts.filter((part) => typeof part?.text === "string" && !part.thought).map((part) => part.text).join("\n"),
    };
  }
  const choice = list(reply.choices)[0];
  const message = choice?.message;
  if (["tool_calls", "function_call"].includes(choice?.finish_reason) || list(message?.tool_calls).length || message?.function_call) {
    return { phase: "working" };
  }
  return {
    phase: choice?.finish_reason === "stop" ? "final" : "failed",
    text: typeof message?.content === "string" ? message.content : texts(message?.content, "text"),
  };
}

export function createHooks({ directory = pageDirectory, now = () => performance.timeOrigin + performance.now() } = {}) {
  return {
    async onRequest(body, ctx) {
      if (ctx.state) delete ctx.state.smartTitle;
      if (ctx.options?.enabled === false || ctx.signal?.aborted || !ctx.state) return;
      if (!allowedOrigins.has(ctx.origin) || ctx.caller?.via?.length || ctx.origin === "local" && ctx.key?.id) {
        ctx.report?.("unauthorized");
        return;
      }
      if (titleSchema.test(body?.text?.format?.name ?? body?.response_format?.json_schema?.name ?? "")) return;
      const identity = sessionIdentity(ctx, body);
      const selected = ctx.options?.agents ?? [];
      if (!identity || !Array.isArray(selected) || (selected.length &&
          !selected.some(value => typeof value === "string" && value.toLowerCase() === identity.agent))) {
        ctx.report?.("unbound");
        return;
      }
      const query = typeof ctx.query === "string" ? ctx.query.slice(0, 1800) : "";
      if (/^\s*(?:# AGENTS\.md instructions|<(?:environment_context|subagent_notification|user_instructions|turn_aborted|system-reminder)\b|You are performing a CONTEXT CHECKPOINT COMPACTION)/i.test(query)) return;
      const started = now();
      const timestamp = Math.floor(started);
      // Preserve the v0.2 time scale. Sub-ms precision also reduces collisions
      // when a gateway reload briefly overlaps with the previous runtime.
      lastEvent = Math.max(lastEvent + 1, Math.floor(started * 1024));
      ctx.state.smartTitle = { ...identity, query, event: lastEvent, timestamp };
      ctx.report?.("ready");
    },

    async onResponse(reply, ctx) {
      const item = ctx.state?.smartTitle;
      if (!item || ctx.signal?.aborted || ctx.options?.enabled === false) return;
      const outcome = replyOutcome(reply, ctx.protocol, ctx.success === true);
      await updateSnapshot(directory, item.key, item.event, (previous) => {
        const title = deriveTitle({
          userText: item.query,
          assistantText: outcome.text,
          phase: outcome.phase,
          previous,
          maxTitleChars: ctx.options?.maxTitleChars,
        });
        return title && { ...title, agent: item.agent, kind: item.kind, updatedAt: item.timestamp };
      }, ctx.signal);
    },
  };
}

export const { onRequest, onResponse } = createHooks();
