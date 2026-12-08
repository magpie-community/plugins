import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isCompactionRequest } from "./protocol.mjs";
import { codexCompactionSignal, claudeCompactionError, isTurnLimit, RECOVERY_MARKER } from "./turn-limit.js";
import { clientOf } from "./identity.mjs";
import { countRequest, onResponse as finishCount } from "./counter.hooks.mjs";
import { onEvent as patchEvent, onResponse as patchResponse } from "./trigger.middleware.js";
import { IDENTITY_HEADERS, registryAt, registryFile } from "./relay-state.mjs";
import { gatewayBase, modelCatalog, summaryModelsOf } from "./catalog.mjs";

const run = promisify(execFile);
const endpointFields = ["responses", "anthropic", "url"];
const providerFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "magpie", "providers.json");

export async function relayStatus(directory) {
  return Object.entries(await registryAt(directory)).map(([id, row]) => ({ id, protocols: Object.keys(row.endpoints), port: row.port }));
}

// Only provider endpoints and local identity headers are changed. Native
// `provider set` preserves the keys and all other Magpie settings. Originals
// and a full pre-edit backup stay on this computer, never in the page API.
export async function configureRelay(options, directory) {
  const registry = await registryAt(directory);
  let config, source;
  try { source = await readFile(providerFile(), "utf8"); config = JSON.parse(source); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  // The relay also supplies the per-engine IDs unavailable to Gateway Hooks.
  // It stays in use when error recovery is off but counting remains enabled.
  const selected = options.enabled ? options.providers : [];
  let backedUp = false;
  for (const provider of config.providers) {
    const previous = registry[provider.id];
    const wanted = selected.includes(provider.id);
    if (!wanted && !previous) continue;
    const endpoints = previous?.endpoints || Object.fromEntries(endpointFields.filter(key => provider[key]).map(key => [key, provider[key]]));
    if (!previous && Object.values(endpoints).some(url => /^http:\/\/127\.0\.0\.1:\d+\/relay\//.test(url))) {
      throw new Error(`${provider.id} 的原供应商地址保存在另一个状态目录，请先用原目录暂停插件并保存`);
    }
    if (wanted && !Object.keys(endpoints).length) continue;
    const changes = [];
    for (const [field, original] of Object.entries(endpoints)) {
      const routePrefix = `/relay/${encodeURIComponent(provider.id)}`;
      const routePath = `${routePrefix}/${field}-api`;
      const target = wanted ? `http://127.0.0.1:${options.pagePort}${routePath}` : original;
      // If the user edited an endpoint outside the plugin, keep that new
      // choice as the original rather than silently restoring an old URL.
      const localRoute = /^http:\/\/127\.0\.0\.1:\d+(\/relay\/.*)$/.exec(provider[field] || "");
      const managedPaths = [routePath, `${routePrefix}/${field}`];
      if (field === "responses") managedPaths.push(routePrefix);
      if (previous && !managedPaths.includes(localRoute?.[1]) && provider[field] !== target) {
        endpoints[field] = provider[field];
        if (!wanted) continue;
      }
      if (/^http:\/\/127\.0\.0\.1:\d+\/relay\//.test(endpoints[field])) {
        throw new Error(`${provider.id} 的已保存上游是插件转发地址，请从接管前的备份恢复原地址`);
      }
      if (provider[field] !== target) changes.push(`${field}=${wanted ? target : endpoints[field]}`);
    }
    const originalHeaders = previous?.headers || {
      ...Object.fromEntries(Object.keys(IDENTITY_HEADERS).map(name => [name, provider.headers?.[name] || ""])),
      ...(previous ? { "X-Call-Compact-Session": previous.sessionHeader || "" } : {}),
    };
    for (const [name, template] of Object.entries(IDENTITY_HEADERS)) {
      const desired = wanted ? template : originalHeaders[name];
      if ((provider.headers?.[name] || "") !== desired) changes.push(`header.${name}=${desired}`);
    }
    if (changes.length) {
      if (!backedUp) {
        await mkdir(join(directory, "backups"), { recursive: true, mode: 0o700 });
        await writeFile(join(directory, "backups", `providers-${Date.now()}.json`), source, { mode: 0o600 });
        backedUp = true;
      }
      // Save before editing, so originals survive an interrupted setup.
      if (wanted) registry[provider.id] = { endpoints, port: options.pagePort, headers: originalHeaders };
      await writeFile(registryFile(directory), JSON.stringify(registry, null, 2) + "\n", { mode: 0o600 });
      await run(process.env.MAGPIE_BINARY || "magpie", ["provider", "set", provider.id, ...changes], { windowsHide: true, timeout: 15000 });
    }
    if (wanted) registry[provider.id] = { endpoints, port: options.pagePort, headers: originalHeaders };
    else delete registry[provider.id];
  }
  await writeFile(registryFile(directory), JSON.stringify(registry, null, 2) + "\n", { mode: 0o600 });
}

export async function handleRelay(req, res, options, directory) {
  const match = /^\/relay\/([^/]+)\/(responses|anthropic|url)(?:-api)?(\/.*|\?.*|$)/.exec(req.url);
  if (!match) { res.writeHead(404).end(); return; }
  const id = decodeURIComponent(match[1]), protocol = match[2];
  const row = (await registryAt(directory))[id];
  const base = row?.endpoints[protocol];
  if (!base) { res.writeHead(404).end("Provider relay is not configured"); return; }
  const target = base.replace(/\/$/, "") + match[3];
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const headers = new Headers(req.headers);
  const session = headers.get("X-Call-Compact-Session") || "";
  const thread = headers.get("X-Call-Compact-Thread") || "";
  const subagent = headers.get("X-Call-Compact-Subagent") || "";
  for (const name of [...Object.keys(IDENTITY_HEADERS), "host", "connection", "content-length", "accept-encoding"]) headers.delete(name);
  let parsed;
  if (body.length) { try { parsed = JSON.parse(body.toString("utf8")); } catch {} }
  const agent = clientOf(headers, parsed);
  const wireProtocol = protocol === "responses" ? "responses" : protocol === "anthropic" ? "anthropic" : "chat";
  const ctx = { agent, session, thread, subagent, kind: subagent ? "subagent" : "", model: `${id}/${parsed?.model || ""}`, protocol: wireProtocol, path: req.url, state: {}, options };
  ctx.canPromptClaude = agent === "claude" || agent === "claude-desktop";
  // Each actual request of one engine is counted at this boundary, including
  // a gateway retry. Listing models and counting tokens are not model calls.
  if (agent && parsed && options.enabled && req.method === "POST" && !req.url.includes("count_tokens")) await countRequest(parsed, ctx);
  const plan = ctx.state.callCompact;
  if (plan?.kind === "threshold-prompt") {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify(claudeCompactionError("prompt is too long: local call threshold reached. Compact the conversation before retrying.")));
    return;
  }
  if (plan?.kind === "recovery-prompt") {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify(claudeCompactionError()));
    return;
  }
  const ctl = new AbortController();
  res.once("close", () => { if (!res.writableFinished) ctl.abort(); });
  let upstream;
  try {
    if (plan?.summaryModel && plan.summaryModel !== ctx.model) {
      upstream = await fetchDedicatedSummary(parsed, ctx.protocol, plan.summaryModel, ctl.signal);
    } else {
      upstream = await fetch(target, { method: req.method, headers, body: body.length ? body : undefined, signal: ctl.signal });
    }
  }
  catch (error) { await finishCount(null, { ...ctx, success: false, transportCode: error.cause?.code || error.code || error.name }); throw error; }
  ctx.status = upstream.status;
  ctx.upstreamRequestId = upstream.headers.get("x-request-id") || upstream.headers.get("request-id") || "";
  const outHeaders = Object.fromEntries([...upstream.headers].filter(([key]) => !["content-length", "content-encoding", "transfer-encoding", "connection"].includes(key)));
  if (upstream.status >= 400) {
    const text = await upstream.text();
    let error;
    try { error = JSON.parse(text); } catch {}
    await finishCount(error, { ...ctx, success: false });
    if (plan && plan.kind !== "compaction" && plan.allowRecovery && options.recoverTurnLimit && isTurnLimit(error) && !isCompactionRequest(parsed || {}, ctx)) {
      if (agent === "codex" && protocol === "responses") {
        await sendCodexRecovery(res, ctx, outHeaders, parsed?.stream); return;
      }
      if (agent.startsWith("claude")) {
        await sendClaudeRecovery(res, ctx, outHeaders); return;
      }
    }
    res.writeHead(upstream.status, outHeaders); res.end(text); return;
  }
  if (plan && upstream.headers.get("content-type")?.includes("json")) {
    await sendJsonReply(res, ctx, outHeaders, await upstream.json()); return;
  }
  if (plan && upstream.body && upstream.headers.get("content-type")?.includes("text/event-stream")) {
    const frames = sseFrames(Readable.fromWeb(upstream.body));
    const prefix = [];
    // Magpie converts a failed Responses stream with no output into a retry.
    // Inspect the opening lifecycle frames before committing the HTTP status.
    if (options.recoverTurnLimit || parsed?.stream === false) {
      for (;;) {
        const next = await frames.next();
        if (next.done) break;
        // Xingchi can label a non-streaming continuation as SSE while sending
        // one complete JSON response. Classify that payload before stream bookkeeping.
        if (next.value.trimStart().startsWith("{")) {
          let reply;
          try { reply = JSON.parse(next.value); } catch {}
          if (reply?.status || reply?.type === "message") {
            await frames.return();
            await sendJsonReply(res, ctx, outHeaders, reply); return;
          }
        }
        const e = frameEvent(next.value);
        if (options.recoverTurnLimit && ["error", "response.failed"].includes(e?.type) && isTurnLimit(e)) {
          await frames.return();
          await finishCount(e, { ...ctx, success: false });
          if (plan.kind !== "compaction" && plan.allowRecovery) {
            if (agent === "codex" && protocol === "responses") {
              await sendCodexRecovery(res, ctx, outHeaders, parsed?.stream); return;
            }
            if (ctx.canPromptClaude) { await sendClaudeRecovery(res, ctx, outHeaders); return; }
          }
          res.writeHead(400, { ...outHeaders, "content-type": "application/json" });
          res.end(JSON.stringify({ error: e.error || e.response?.error || { code: e.code, message: e.message } }));
          return;
        }
        if (!e && next.value.trimStart().startsWith(":")) continue;
        if (e?.type === "ping") continue;
        prefix.push(next.value);
        if (!["response.created", "response.in_progress", "message_start"].includes(e?.type)) break;
      }
    }
    res.writeHead(upstream.status, outHeaders);
    await pipeline(rewriteStream(frames, ctx, prefix), res);
    return;
  }
  res.writeHead(upstream.status, outHeaders);
  if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
  else res.end();
}

async function sendJsonReply(res, ctx, headers, original) {
  const reply = patchResponse(original, ctx) || original;
  const success = ctx.status < 400 && !reply.error && !["failed", "incomplete"].includes(reply.status);
  await finishCount(reply, { ...ctx, success });
  res.writeHead(ctx.status, { ...headers, "content-type": "application/json" });
  res.end(JSON.stringify(reply));
}

async function fetchDedicatedSummary(source, protocol, model, signal) {
  const gateway = gatewayBase();
  if (!summaryModelsOf(await modelCatalog(signal, gateway)).includes(model)) throw new Error(`专用摘要模型 ${model} 已不在 Magpie 模型目录中`);
  const responses = protocol === "responses";
  const body = { model, stream: source.stream === true };
  const fields = responses ? ["input", "instructions", "tools", "tool_choice", "max_output_tokens"] : ["messages", "system", "tools", "tool_choice", "max_tokens"];
  for (const key of fields) if (source[key] !== undefined) body[key] = source[key];
  if (responses) body.store = false;
  // Re-enter Magpie as a new internal call. Credentials, cache keys and
  // session/agent headers of the original vendor must not follow the history.
  const headers = { authorization: "Bearer magpie", "content-type": "application/json", "user-agent": "magpie-call-compact" };
  if (!responses) headers["anthropic-version"] = "2023-06-01";
  return fetch(new URL(responses ? "/v1/responses" : "/v1/messages", gateway), { method: "POST", headers, body: JSON.stringify(body), signal });
}

async function sendClaudeRecovery(res, ctx, headers) {
  await finishCount({ metadata: { [RECOVERY_MARKER]: "session_turn_limit_exceeded" } }, { ...ctx, success: true });
  res.writeHead(400, { ...headers, "content-type": "application/json" });
  res.end(JSON.stringify(claudeCompactionError()));
}

async function sendCodexRecovery(res, ctx, headers, stream) {
  const signal = codexCompactionSignal(ctx.state.callCompact);
  await finishCount(signal.response, { ...ctx, success: true });
  if (stream) {
    // Magpie needs the recovery ID from the start of the response lifecycle
    // to preserve Codex's continuation control fields after stream conversion.
    const start = { type: "response.created", response: { ...signal.response, status: "in_progress", usage: null } };
    res.writeHead(200, { ...headers, "content-type": "text/event-stream" });
    res.end(`event: response.created\ndata: ${JSON.stringify(start)}\n\nevent: response.completed\ndata: ${JSON.stringify(signal)}\n\n`);
  } else {
    res.writeHead(200, { ...headers, "content-type": "application/json" });
    res.end(JSON.stringify(signal.response));
  }
}

async function* sseFrames(source) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of source) {
    buffer += decoder.decode(chunk, { stream: true });
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      yield buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) yield buffer;
}

function frameEvent(text) {
  const data = text.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
  if (!data || data === "[DONE]") return;
  try { return JSON.parse(data); } catch { return; }
}

// Keep model output in order and finalize the counter on completion or disconnect.
async function* rewriteStream(frames, ctx, prefix) {
  let reply = null, completed = false, recovered = false;
  function frame(text) {
    const original = frameEvent(text);
    if (!original) return text + "\n\n";
    const event = patchEvent(original, ctx) || original;
    recovered ||= isTurnLimit(original) && event !== original;
    if (event.type === "response.completed") { reply = event.response; completed = true; }
    if (event.type === "message_start") reply = { usage: { ...event.message.usage } };
    if (event.type === "message_delta") reply = { ...reply, usage: { ...reply?.usage, ...event.usage } };
    if (event.type === "message_stop") completed = true;
    if (["error", "response.failed"].includes(event.type)) { reply = event; completed = false; }
    return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  }
  try {
    for (const text of prefix) yield frame(text);
    for await (const text of frames) yield frame(text);
  } catch (error) {
    ctx.transportCode = error.cause?.code || error.code || error.name;
    throw error;
  } finally {
    await frames.return();
    if (recovered) {
      reply = { ...reply, metadata: { [RECOVERY_MARKER]: "session_turn_limit_exceeded" } };
    }
    await finishCount(reply, { ...ctx, success: completed || recovered });
  }
}
