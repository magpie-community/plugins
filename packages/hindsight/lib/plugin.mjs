import { isDeepStrictEqual } from "node:util";
import { agentId, agentPolicy, configuration, gatewayBank, policyId } from "./config.mjs";
import { ApiError, Hindsight, recallTimeout } from "./hindsight.mjs";
import { continuesTools, finalAnswer, memoryBlock, replyToolIds, responseTools, utf8Prefix } from "./protocol.mjs";
import { conversationIdentity, createConversationStore, hash, hasNewUserTurn, historyText, injected, latestToolIds, replay, turnKeys, turns, userText } from "./turns.mjs";

const report = (ctx, code, bytes) => {
  try { ctx?.report?.(code, bytes); } catch { /* Diagnostics never affect traffic. */ }
};
const failureCode = error => error instanceof ApiError ? error.code : "invalid";
const RETRYABLE = new Set(["unavailable", "timeout", "rate-limited"]);
const BANK_COOLDOWN_MS = 15000;
const WRITE_WINDOW_MS = 30 * 60 * 1000;
const MAX_PENDING_RECALLS = 16;
const callerAgent = ctx => ctx.agent && ctx.agent !== "magpie" ? ctx.agent : ctx.caller?.agent || ctx.agent;

function stopWaiting(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new ApiError("cancelled"));
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new ApiError("cancelled"));
    signal.addEventListener("abort", cancel, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

function operationId(hash) {
  return [hash.slice(0, 8), hash.slice(8, 12), "5" + hash.slice(13, 16),
    "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
}

export function createPlugin({ fetcher = fetch, nativePolicy = () => ({}), observe = () => {}, checkBank } = {}) {
  const conversation = createConversationStore();
  const health = new Map();
  // Magpie clones options per request but passes the same state to onResponse.
  // Keep the original credentials only as long as that request is reachable.
  const captureConfigs = new WeakMap();
  const toolTurns = new WeakMap();
  let pendingRecalls = 0;
  let lastOptions;

  function parseOptions(raw = {}) {
    // Magpie sends fresh JSON objects. Reuse just the last anonymous snapshot.
    // Re-read env credentials on every authenticated request, even on rotation
    // at the same URL. Do not use JSON.stringify: it aliases invalid values.
    if (lastOptions && isDeepStrictEqual(raw, lastOptions.raw)) return lastOptions;
    lastOptions = undefined;
    const baseConfig = Object.freeze(configuration(raw));
    const revision = hash(baseConfig).slice(0, 12);
    if (!baseConfig.api_key) {
      for (const rule of Object.values(baseConfig.agent_policies)) Object.freeze(rule);
      for (const value of Object.values(baseConfig)) {
        if (value && typeof value === "object") Object.freeze(value);
      }
      lastOptions = { raw: structuredClone(raw), baseConfig, revision };
    }
    return { baseConfig, revision };
  }

  function prepareCapture(ctx, config, query, turnId, agent) {
    const run = { query, turnId, agent };
    captureConfigs.set(run, config);
    ctx.state.hindsight = run;
  }

  function record(ctx, config, action, code, extras = {}) {
    try {
      observe({ agent: policyId(config, callerAgent(ctx)) || "unknown",
        protocol: ctx.protocol, bank: config?.bank, action, code, ...extras }, config);
    } catch { /* Observability is always best effort. */ }
  }

  function dispatchRecall(query, ctx, config, override) {
    const budget = recallTimeout(config.gatewayTimeoutMs);
    if (!budget) {
      record(ctx, config, "recall", "budget");
      return Promise.reject(new ApiError("budget"));
    }
    const identity = hash([config.hindsight_api, config.bank, ...(config.api_key ? [config.api_key] : [])]);
    const now = Date.now();
    const previous = health.get(identity);
    if (previous?.until > now || (previous?.until && previous.probing))
      return Promise.reject(new ApiError("cooldown"));
    if (pendingRecalls >= MAX_PENDING_RECALLS) return Promise.reject(new ApiError("busy"));
    // Start a fresh probe after cooldown. Old concurrent requests retain their
    // own entry, so a late response cannot unlock or re-close this probe.
    const probing = Boolean(previous?.until);
    const healthEntry = !previous || probing ? { failures: 0, until: previous?.until ?? 0, probing } : previous;
    health.delete(identity);
    health.set(identity, healthEntry);
    if (health.size > 32) health.delete(health.keys().next().value);
    pendingRecalls++;
    const start = Date.now();
    const lookup = async () => {
      const client = new Hindsight(config, fetcher);
      if (override && checkBank) {
        const deadline = AbortSignal.timeout(budget);
        const valid = await stopWaiting(Promise.resolve().then(() => checkBank(config, budget)), deadline).catch(() => false);
        if (deadline.aborted) throw new ApiError("timeout");
        if (!valid) throw new ApiError("bank-unverified");
      }
      return client.recall(query, budget - (Date.now() - start));
    };
    return lookup().then(memories => {
      const text = memoryBlock(memories, config.recall_max_tokens, config.injection_max_bytes - 2);
      if (!healthEntry.until || probing) {
        healthEntry.failures = 0;
        healthEntry.until = 0;
      }
      record(ctx, config, "recall", text ? "hit" : "empty", { ms: Date.now() - start, bytes: Buffer.byteLength(text) });
      return text;
    }, error => {
      const code = failureCode(error);
      if (code === "bank-unverified") record(ctx, config, "policy", code);
      if (RETRYABLE.has(code) && (++healthEntry.failures >= 3 || code === "rate-limited" || probing)) {
        healthEntry.until = Date.now() + BANK_COOLDOWN_MS;
      } else if (!RETRYABLE.has(code) && probing) {
        // Non-retryable response proves the server is reachable; exit half-open cooldown.
        healthEntry.failures = 0;
        healthEntry.until = 0;
      }
      record(ctx, config, "recall", code, { ms: Date.now() - start });
      throw error;
    }).finally(() => {
      if (probing) healthEntry.probing = false;
      pendingRecalls--;
    });
  }

  return {
    async onRequest(body, ctx = {}) {
      toolTurns.delete(ctx.state);
      if (ctx.state) delete ctx.state.hindsight;
      if (ctx.origin !== "local" && ctx.origin !== "magpie-key") {
        report(ctx, "skipped");
        return undefined;
      }
      if (!body || typeof body !== "object" || Array.isArray(body) || ctx.signal?.aborted) {
        report(ctx, "skipped");
        return undefined;
      }
      let baseConfig, revision;
      try { ({ baseConfig, revision } = parseOptions(ctx.options)); }
      catch { report(ctx, "invalid"); record(ctx, null, "policy", "invalid"); return undefined; }
      const agent = callerAgent(ctx);
      const identity = agentId(agent);
      const policy = agentPolicy(baseConfig, agent, nativePolicy(identity));
      const bank = gatewayBank(baseConfig, agent);
      const override = bank !== baseConfig.bank;
      const config = override ? Object.freeze({ ...baseConfig, bank }) : baseConfig;
      const shouldRecall = policy.recall.owner === "gateway";
      const shouldCapture = policy.capture.owner === "gateway";
      record(ctx, config, "request", "seen", { revision });
      if (!shouldRecall) record(ctx, config, "policy", policy.recall.reason);
      if (policy.recall.reason === "native-conflict" || policy.capture.reason === "native-conflict")
        record(ctx, config, "policy", "native-conflict");
      if (!shouldRecall && !shouldCapture) { report(ctx, "skipped"); return undefined; }

      const all = turns(body, ctx.protocol);
      const turn = all.at(-1);
      const previousResponse = ctx.protocol === "responses" && typeof body.previous_response_id === "string"
        ? body.previous_response_id : "";
      ctx.state ??= {};
      if (!turn) {
        const previous = shouldCapture && previousResponse && conversation(ctx, config).get("response:" + previousResponse);
        if (previous && continuesTools(body.input, previous.tools))
          prepareCapture(ctx, config, previous.query, previous.turnId, agent);
        report(ctx, "skipped");
        return undefined;
      }

      // Stateless calls cannot replay other turns. Skip their entire history key chain.
      const cache = ctx.session || turn.id || previousResponse ? conversation(ctx, config) : null;
      const keys = cache ? turnKeys(all, all.length === 1 ? previousResponse : "", cache) : [];
      let key = keys.at(-1);
      const continuation = !hasNewUserTurn(body, ctx.protocol, turn);
      const rawText = userText(turn.text).trim();
      const query = utf8Prefix(typeof ctx.query === "string" ? userText(ctx.query).trim() : rawText, 8192);
      // Compaction can change the prefix hash while a tool is running. A known
      // tool ID AND the same visible user turn can recover just this turn.
      const fingerprint = ctx.session && rawText ? hash([turn.id, historyText(rawText)]) : "";
      let known = cache?.get(key);
      if (fingerprint && continuation) {
        const ids = latestToolIds(body, ctx.protocol, turn);
        const links = ids.length > 64 ? [] : ids.map(id =>
          typeof id === "string" && id && id.length <= 256 ? cache.get("tool:" + hash([fingerprint, id])) : undefined);
        const link = links.find(Boolean);
        if (link && links.every(item => item?.binding === link.binding)) {
          const linked = cache.get(link.turnId);
          // After truncation a repeated prompt may occupy an older turn's
          // prefix. Never replay that older block on a later follow-up.
          if (linked?.binding === link.binding && known && key !== link.turnId) known.ambiguousHistory = true;
          key = link.turnId;
          known = linked?.binding === link.binding ? linked : undefined;
        } else if (link || known?.binding || known?.ambiguousHistory || ids.length > 64 ||
                   cache.sharedSession || (known && cache.hasOtherTurn(key, fingerprint))) {
          // A prefix alone cannot establish ownership once this host session
          // has used several identities. Unbound legacy turns still work when
          // there is just one scope and the visible history is unambiguous.
          known = undefined;
        }
      }
      const recovered = continuation && key !== keys.at(-1) && Boolean(known);
      const alreadyInjected = injected(turn);
      const kept = continuation || alreadyInjected || known?.query === query ? known : undefined;
      const reusable = kept?.promise !== undefined || kept?.text !== undefined;
      const effective = kept?.query ?? (continuation ? "" : query);
      const canRecall = shouldRecall && rawText && effective && !alreadyInjected && (!continuation || reusable);
      if (fingerprint && effective) toolTurns.set(ctx.state, { cache, key, fingerprint, effective });
      // The host's cleaned question can differ from the original wire text
      // (attachments) and from the next request's query (tool output).
      if (shouldCapture && rawText && effective) {
        prepareCapture(ctx, config, effective, key ?? "", agent);
        if (cache && !kept && !canRecall) cache.set(key, { query, fingerprint });
      }

      let block = "";
      if (canRecall) {
        const recall = reusable ? kept : { query, fingerprint, promise: dispatchRecall(query, ctx, config, override) };
        if (!reusable) {
          if (cache) cache.set(key, recall);
          recall.promise.then(text => {
            recall.text = text;
            delete recall.promise;
            if (cache?.get(key) === recall) cache.set(key, recall);
          }, () => {
            if (cache?.get(key) === recall) {
              if (shouldCapture) cache.set(key, { query, fingerprint });
              else cache.delete(key);
            }
          });
        }
        try {
          block = recall.text ?? await stopWaiting(recall.promise, ctx.signal);
          if (reusable) record(ctx, config, "recall", recovered ? "restored" : "reused");
          report(ctx, block ? "ready" : "empty", Buffer.byteLength(block));
        } catch (error) {
          const code = failureCode(error);
          if (["cancelled", "cooldown", "busy"].includes(code)) record(ctx, config, "recall", code);
          report(ctx, code);
        }
      } else {
        report(ctx, "skipped");
        if (shouldRecall) record(ctx, config, "recall", alreadyInjected ? "already-injected" : continuation ? "continuation" : "skipped");
      }

      if (!shouldRecall || ctx.signal?.aborted) return undefined;
      const history = key === keys.at(-1) && (!continuation || kept) ? cache : null;
      const bytes = replay(all, keys, history, block, config.injection_max_bytes, config.max_replay_blocks);
      if (bytes) record(ctx, config, "injection", "applied", { bytes });
      return bytes || alreadyInjected ? body : undefined;
    },

    async onResponse(reply, ctx = {}) {
      const pending = toolTurns.get(ctx.state);
      if (pending && ctx.success === true) {
        for (const id of replyToolIds(reply, ctx.protocol)) {
          const entry = pending.cache.get(pending.key);
          if (entry?.query !== pending.effective) break;
          // An updated query can replace an entry without changing the wire
          // turn key. An old tool result must never bind to that replacement.
          entry.binding ??= {};
          const link = "tool:" + hash([pending.fingerprint, id]);
          pending.cache.set(link, { turnId: pending.key, binding: entry.binding }, 15 * 60 * 1000);
        }
      }
      const run = ctx.state?.hindsight;
      const config = captureConfigs.get(run);
      if (!config) return undefined;
      if (ctx.success !== true) { report(ctx, "skipped"); return undefined; }
      const cache = conversation(ctx, config);
      if (ctx.protocol === "responses" && reply?.status === "completed" && !reply.error) {
        const tools = responseTools(reply).slice(0, 64);
        if (tools.length && typeof reply.id === "string" && reply.id)
          cache.set("response:" + reply.id, {
            turnId: run.turnId || hash(["response", reply.id]),
            query: run.query,
            tools: tools.map(({ type, call_id, id }) => ({ type, call_id, id }))
          }, 15 * 60 * 1000);
      }
      const answer = userText(finalAnswer(reply, ctx.protocol)).trim();
      if (!answer) { report(ctx, "skipped"); return undefined; }
      const replyId = typeof reply.id === "string" && reply.id || reply.responseId;
      const turnId = run.turnId || replyId;
      if (typeof turnId !== "string" || !turnId) {
        record(ctx, config, "capture", "unidentified");
        report(ctx, "skipped");
        return undefined;
      }
      const scope = conversationIdentity(ctx, config);
      const digest = hash([scope, turnId, replyId, run.query, answer]);
      const documentId = "magpie-" + digest;
      const id = operationId(hash(["retain", documentId]));
      const submissionKey = "retain:" + id;
      if (cache.get(submissionKey)) {
        record(ctx, config, "capture", "duplicate");
        report(ctx, "skipped");
        return undefined;
      }
      const reservation = {};
      cache.set(submissionKey, reservation, WRITE_WINDOW_MS);

      let dispatched = false;
      try {
        if (ctx.signal?.aborted) throw new ApiError("cancelled");
        if (checkBank && !await stopWaiting(checkBank(config), ctx.signal)) throw new ApiError("bank-unverified");
        if (ctx.signal?.aborted) throw new ApiError("cancelled");
        const client = new Hindsight(config, fetcher);
        dispatched = true;
        const result = await client.retain({ query: run.query, answer, documentId, operationId: id,
          agent: run.agent, protocol: ctx.protocol }, ctx.signal);
        if (result?.success !== true) throw new ApiError("invalid");
        const bytes = Buffer.byteLength(run.query) + Buffer.byteLength(answer);
        const operation = result.operation_id ?? result.operation_ids?.[0];
        record(ctx, config, "capture", "submitted", { operation, bytes });
        report(ctx, "submitted", bytes);
      } catch (error) {
        const code = failureCode(error);
        if (!dispatched && cache.get(submissionKey) === reservation) cache.delete(submissionKey);
        const uncertain = dispatched && (RETRYABLE.has(code) || code === "cancelled");
        record(ctx, config, "capture", uncertain ? "unconfirmed" : code, { operation: uncertain ? id : undefined });
        report(ctx, code);
      }
      return undefined;
    }
  };
}
