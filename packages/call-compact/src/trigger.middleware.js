import { BRIDGE } from "./bridge.js";
import { isTurnLimit, claudeCompactionError, codexCompactionSignal } from "./turn-limit.js";

export const events = ["response.completed", "message_start", "message_delta", "error", "response.failed", "response.output_item.added", "response.output_text.delta", "response.function_call_arguments.delta"];

export function onRequest(body, ctx) {
  const plan = body[BRIDGE];
  if (plan === undefined) return;
  delete body[BRIDGE];
  ctx.state.callCompact = plan;
  return body;
}

function inflated(usage, tokens, responses) {
  const value = { ...usage, input_tokens: Math.max(usage?.input_tokens || 0, tokens) };
  if (responses) {
    value.total_tokens = Math.max(usage?.total_tokens || 0, value.input_tokens + (value.output_tokens || 0));
  }
  return value;
}

export function onEvent(event, ctx) {
  const plan = ctx.state.callCompact;
  if (!plan) return;
  if (plan.relay && ctx.protocol === "responses" && event.type === "response.completed" && event.response?.id?.startsWith("resp_call_compact_")) {
    return codexCompactionSignal({ ...plan, requestId: event.response.id.slice("resp_call_compact_".length) });
  }
  // The relay already classified its upstream, client and summary requests.
  if (plan.relay) return;
  // Magpie may decode and re-encode a provider's stream, retaining its ID
  // while dropping extension fields. Restore our local control signal at
  // the last middleware point, after that translation.
  if (ctx.protocol === "responses" && event.type === "response.completed" && event.response?.id === `resp_call_compact_${plan.requestId}`) {
    return codexCompactionSignal(plan);
  }
  if (event.type === "response.output_item.added" || event.type === "response.output_text.delta" || event.type === "response.function_call_arguments.delta") {
    ctx.state.hasOutput = true;
    return;
  }
  if (plan.recoverTurnLimit && plan.allowRecovery !== false && ctx.protocol === "responses" && !ctx.state.hasOutput && ["error", "response.failed"].includes(event.type) && isTurnLimit(event)) {
    ctx.state.hasOutput = true;
    if (ctx.canPromptClaude) return;
    return codexCompactionSignal(plan);
  }
  if (plan?.recoverTurnLimit && plan.allowRecovery !== false && !ctx.canPromptClaude && ctx.protocol === "anthropic" && event.type === "error" && isTurnLimit(event)) {
    return claudeCompactionError();
  }
  if (!plan?.trigger) return;
  if (ctx.protocol === "responses" && event.type === "response.completed" && event.response?.status === "completed") {
    event.response.usage = inflated(event.response.usage, plan.triggerTokens, true);
    return event;
  }
  if (ctx.protocol !== "anthropic") return;
  if (event.type === "message_start") {
    event.message.usage = inflated(event.message.usage, plan.triggerTokens, false);
    return event;
  }
  if (event.type === "message_delta" && event.usage) {
    event.usage = inflated(event.usage, plan.triggerTokens, false);
    return event;
  }
}

export function onResponse(reply, ctx) {
  const plan = ctx.state.callCompact;
  if (plan?.relay && ctx.protocol === "responses" && ctx.status < 400 && reply.id?.startsWith("resp_call_compact_")) return codexCompactionSignal({ ...plan, requestId: reply.id.slice("resp_call_compact_".length) }).response;
  if (plan && ctx.protocol === "responses" && ctx.status < 400 && reply.id === `resp_call_compact_${plan.requestId}`) return codexCompactionSignal(plan).response;
  if (plan?.recoverTurnLimit && plan.allowRecovery !== false && !plan.relay && ctx.protocol === "anthropic" && ctx.status === 400 && isTurnLimit(reply)) {
    return claudeCompactionError();
  }
  if (!plan?.trigger || ctx.status >= 400) return;
  if (ctx.protocol === "responses" && reply.status === "completed") {
    reply.usage = inflated(reply.usage, plan.triggerTokens, true);
    return reply;
  }
  if (ctx.protocol === "anthropic" && reply.type === "message") {
    reply.usage = inflated(reply.usage, plan.triggerTokens, false);
    return reply;
  }
}
