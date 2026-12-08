import { BRIDGE } from "./bridge.js";
import { optionsOf, modelIsSelected } from "./options.mjs";
import { checkpointStateOf, historyOf, isCompactionRequest, isNativeClaudeSummary } from "./protocol.mjs";
import { stateDirectory, updateSession } from "./store.mjs";
import { randomUUID } from "node:crypto";
import { event } from "./activity.mjs";
import { appendDiagnostics } from "./diagnostics.mjs";
import { isTurnLimit, RECOVERY_MARKER } from "./turn-limit.js";
import { modelOf } from "./desktop-model.mjs";
import { counterKey, identityOf } from "./identity.mjs";
import { registryAt } from "./relay-state.mjs";
import { modelCatalog } from "./catalog.mjs";

export async function onRequest(body, ctx) {
  const options = optionsOf(ctx.options);
  if (!options.enabled || !["responses", "anthropic"].includes(ctx.protocol)) return;
  if (!["codex", "claude", "claude-desktop"].includes(ctx.agent)) return;
  const requestedModel = ctx.model || body.model || "";
  const model = await modelOf(requestedModel, ctx);
  if (!model) return;
  // Hooks do not receive Claude's agent ID. For relayed providers, count at
  // the provider boundary where Magpie expands its native identity templates.
  // The final middleware still restores Codex's continuation control fields.
  const provider = model.split("/")[0];
  const directory = stateDirectory(options.stateDir);
  const routes = await registryAt(directory);
  const selected = modelIsSelected(model, options);
  let routedGroup = false;
  if (selected && !routes[provider] && Object.keys(routes).length) {
    routedGroup = (await modelCatalog().catch(() => [])).some(row => row.id === model && row.magpie_label?.includes("routing group"));
  }
  if (routes[provider] || (Object.keys(routes).length && (!selected || routedGroup))) {
    ctx.state.callCompact = { relay: true };
    return { ...body, [BRIDGE]: { relay: true, recoverTurnLimit: options.recoverTurnLimit, triggerTokens: options.triggerTokens } };
  }
  if (!selected) return;
  return countRequest(body, { ...ctx, model }, options);
}

export async function countRequest(body, ctx, options = optionsOf(ctx.options)) {
  const identity = identityOf(body, ctx);
  const model = ctx.model || body.model || "";
  const requestedModel = ctx.clientModel || body.model || model;
  const provider = model.split("/")[0];
  const directory = stateDirectory(options.stateDir);
  if (!identity) {
    const reason = ctx.kind === "subagent" ? "unbound-subagent" : "unbound";
    ctx.report?.(reason);
    await appendDiagnostics(directory, { agent: ctx.agent, provider, model }, [{ at: new Date().toISOString(), type: reason, protocol: ctx.protocol }]).catch(error => {
      console.error(`[call-compact] Diagnostic log write failed (${error.code || error.name})`);
    });
    return;
  }
  const { session } = identity;
  const key = counterKey(ctx.agent, identity, provider);
  const requestId = randomUUID();
  const now = new Date().toISOString();
  if (isCompactionRequest(body, ctx)) {
    const summaryModel = ctx.canPromptClaude && options.summaryModel && isNativeClaudeSummary(body, ctx.protocol) ? options.summaryModel : "";
    const record = await updateSession(directory, key, state => {
      if (!state) return null;
      state.compactionRequestId = requestId;
      state.compactionStage = "generating";
      state.lastCompactionAttemptAt = now;
      state.lastActivityAt = now;
      state.lastSummaryModel = summaryModel || model;
      const history = historyOf(body, ctx.protocol);
      const itemTypes = [...new Set(history.map(item => item.type || item.role || "unknown"))];
      const contentTypes = [...new Set(history.flatMap(item => Array.isArray(item.content) ? item.content.map(part => part.type || "unknown") : [typeof item.content]))];
      event(state, "compaction-start", { model: state.lastSummaryModel, requestId, protocol: ctx.protocol, historyItems: history.length, inputBytes: Buffer.byteLength(JSON.stringify(body)), maxOutputTokens: body.max_output_tokens ?? body.max_tokens, toolCount: body.tools?.length || 0, itemTypes, contentTypes }, now);
      return state;
    });
    if (record || summaryModel) ctx.state.callCompact = { directory, key, requestId, cycle: record?.cycle, kind: "compaction", summaryModel };
    return;
  }
  const history = historyOf(body, ctx.protocol);
  const { checkpoint, checkpointItems } = checkpointStateOf(history);
  const record = await updateSession(directory, key, previous => {
    const state = previous || {
      version: 2, agent: ctx.agent, ...identity, provider,
      count: 0, cycle: 0, totalRequests: 0, signals: 0, cycleSignals: 0,
      checkpoint, checkpointItems, historyItems: history.length, createdAt: now,
    };
    // Magpie expands its own Codex compaction item to a summary message before
    // hooks run. Recognize both that text and unexpanded native items.
    const seen = state.seenCheckpoints || (state.checkpoint ? [state.checkpoint] : []);
    const newCheckpoint = checkpoint && !seen.includes(checkpoint);
    // Codex can retain more user messages before a summary while replacing
    // the turns after it. Compare that suffix, not the whole history length.
    const repeatedSummary = checkpoint && checkpoint === state.checkpoint && checkpointItems < (state.checkpointItems ?? state.historyItems);
    if (state.pendingSummary) {
      if (newCheckpoint || repeatedSummary) {
        // The successful summary reply already reset the counter. A later
        // checkpoint confirms it, without resetting the same cycle twice.
        state.lastCompactionAt = now;
        state.compactionStage = "";
        event(state, "compaction", { requestId, protocol: ctx.protocol }, now);
      } else {
        // A returned summary is not proof the client installed it. Restore
        // the old cycle when the next request still carries the old history.
        const saved = state.pendingSummary;
        state.count += saved.count;
        state.cycle = saved.cycle;
        state.cycleSignals = saved.cycleSignals;
        state.turnLimitPending = saved.turnLimitPending;
        state.cycleRecoveries = saved.cycleRecoveries;
        state.compactionStage = "unconfirmed";
        event(state, "summary-unconfirmed", { requestId, protocol: ctx.protocol }, now);
      }
      delete state.pendingSummary;
    } else if (newCheckpoint || repeatedSummary) {
      state.count = 0;
      state.cycle += 1;
      state.lastCompactionAt = now;
      state.cycleSignals = 0;
      state.turnLimitPending = false;
      state.cycleRecoveries = 0;
      state.compactionStage = "";
      event(state, "compaction", { requestId, protocol: ctx.protocol }, now);
    }
    state.checkpoint = checkpoint;
    if (checkpoint) state.seenCheckpoints = [...new Set([...seen, checkpoint])].slice(-64);
    state.checkpointItems = checkpointItems;
    state.historyItems = history.length;
    // A background Claude request may consume the first overflow prompt without
    // installing a summary. Keep foreground retries local until a checkpoint
    // confirms compaction, including after restart or a failed summary request.
    if (options.recoverTurnLimit && ctx.canPromptClaude && state.turnLimitPending) {
      state.lastActivityAt = now;
      state.lastRecoveryAt = now;
      state.lastResponse = "recovery-signal";
      event(state, "recovery-prompt", { requestId, protocol: ctx.protocol }, now);
      ctx.state.callCompact = { directory, key, requestId, cycle: state.cycle, kind: "recovery-prompt" };
      return state;
    }
    // Summaries and requests carrying a fresh checkpoint have already been
    // handled above. Keep old-history retries local, including after restart.
    if (options.triggerOnInterval && ctx.canPromptClaude && state.count >= options.interval) {
      if (state.thresholdPromptCycle !== state.cycle) {
        state.thresholdPromptCycle = state.cycle;
        state.compactionStage = "requested";
        state.signals += 1;
        state.cycleSignals = (state.cycleSignals || 0) + 1;
        state.lastSignalAt = now;
        event(state, "threshold-prompt", { count: state.count }, now);
      }
      state.lastActivityAt = now;
      ctx.state.callCompact = { kind: "threshold-prompt" };
      return state;
    }
    state.count += 1;
    state.totalRequests += 1;
    state.model = model;
    state.clientModel = requestedModel;
    state.interval = options.interval;
    state.updatedAt = now;
    state.lastRequestAt = now;
    state.lastActivityAt = now;
    state.lastRequestId = requestId;
    state.lastResponse = "pending";
    if (ctx.cwd) state.cwd = String(ctx.cwd);
    event(state, "request", { count: state.count, requestId, protocol: ctx.protocol, historyItems: history.length }, now);
    return state;
  });
  if (["threshold-prompt", "recovery-prompt"].includes(ctx.state.callCompact?.kind)) return;
  const trigger = !ctx.canPromptClaude && ((options.triggerOnInterval && record.count >= options.interval) || (options.recoverTurnLimit && record.turnLimitPending === true));
  const allowRecovery = ctx.canPromptClaude === true || !record.cycleRecoveries;
  ctx.state.callCompact = { directory, key, requestId, cycle: record.cycle, trigger, triggerTokens: options.triggerTokens, recoverTurnLimit: options.recoverTurnLimit, allowRecovery };
  ctx.report?.("ready");
  return {
    ...body,
    [BRIDGE]: { requestId, trigger, triggerTokens: options.triggerTokens, recoverTurnLimit: options.recoverTurnLimit, allowRecovery },
  };
}

export async function onResponse(reply, ctx) {
  const plan = ctx.state.callCompact;
  if (!plan || plan.relay) return;
  await updateSession(plan.directory, plan.key, state => {
    if (!state || state.cycle !== plan.cycle) return state;
    const now = new Date().toISOString();
    const failure = reply?.error || reply?.response?.error || reply;
    const details = { requestId: plan.requestId, protocol: ctx.protocol };
    if (ctx.status !== undefined) details.status = ctx.status;
    if (ctx.upstreamRequestId) details.upstreamRequestId = ctx.upstreamRequestId;
    if (ctx.transportCode) details.transportCode = ctx.transportCode;
    if (reply?.status || reply?.response?.status) details.responseStatus = reply.status || reply.response.status;
    details.hasError = Boolean(reply?.error || reply?.response?.error);
    if (typeof failure?.code === "string") details.errorCode = failure.code;
    if (typeof failure?.type === "string") details.errorType = failure.type;
    if (plan.kind === "compaction") {
      if (state.compactionRequestId !== plan.requestId) return state;
      state.lastActivityAt = now;
      if (ctx.success) {
        // A client can retry a returned summary before installing it (for
        // example, missing <summary> tags). These attempts are one pending
        // compaction, and must not overwrite the saved count or add cycles.
        if (!state.pendingSummary) {
          state.pendingSummary = { count: state.count, cycle: state.cycle, cycleSignals: state.cycleSignals || 0, turnLimitPending: state.turnLimitPending || false, cycleRecoveries: state.cycleRecoveries || 0 };
          state.cycle += 1;
        }
        state.count = 0;
        state.cycleSignals = 0;
        state.turnLimitPending = false;
        state.cycleRecoveries = 0;
        state.compactionStage = "summary-ready";
        state.lastSummaryAt = now;
        state.lastResponse = "summary-ready";
        event(state, "summary-returned", details, now);
      } else {
        state.compactionStage = "failed";
        state.lastResponse = "summary-failed";
        state.failedResponses = (state.failedResponses || 0) + 1;
        event(state, "compaction-failed", { ...details, ...(isTurnLimit(reply) ? { reason: "turn-limit" } : {}) }, now);
      }
      return state;
    }
    const recovered = reply?.metadata?.[RECOVERY_MARKER] === "session_turn_limit_exceeded";
    if (recovered) {
      if (state.lastTurnLimitRequestId !== plan.requestId) {
        state.turnLimitErrors = (state.turnLimitErrors || 0) + 1;
        event(state, "turn-limit", details, now);
      }
      if (state.lastRecoveryRequestId !== plan.requestId) {
        state.cycleRecoveries = (state.cycleRecoveries || 0) + 1;
        state.lastRecoveryRequestId = plan.requestId;
        event(state, "recovery-signal", details, now);
      }
      state.lastTurnLimitRequestId = plan.requestId;
      state.turnLimitPending = true;
      state.lastTurnLimitAt = now;
      state.lastRecoveryAt = now;
      state.lastResponse = "recovery-signal";
    }
    if (!ctx.success) state.failedResponses = (state.failedResponses || 0) + 1;
    if (state.lastRequestId === plan.requestId) {
      if (!recovered) state.lastResponse = ctx.success ? "completed" : state.lastTurnLimitRequestId === plan.requestId ? "turn-limit" : "failed-or-incomplete";
      state.lastResponseAt = now;
    }
    if (!ctx.success && isTurnLimit(reply)) {
      state.turnLimitPending = plan.recoverTurnLimit;
      state.turnLimitErrors = (state.turnLimitErrors || 0) + 1;
      state.lastTurnLimitAt = now;
      state.lastTurnLimitRequestId = plan.requestId;
      event(state, "turn-limit", { ...details, client: state.agent }, now);
    }
    const usage = reply?.usage;
    if (ctx.success && (plan.trigger || recovered) && usage?.input_tokens >= plan.triggerTokens) {
      state.signals += 1;
      state.cycleSignals = (state.cycleSignals || 0) + 1;
      state.lastSignalAt = now;
      event(state, "signal", {}, now);
    } else if (!ctx.success && !isTurnLimit(reply)) {
      event(state, "failed", details, now);
    }
    return state;
  });
}
