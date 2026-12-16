import { createHmac, timingSafeEqual } from "node:crypto";
import { BASE, BridgeError, DumateApi } from "./dumate.mjs";

const jsonHeaders = { "content-type": "application/json; charset=utf-8" };
const imageData = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/;
const customToolPrefix = "magpie_";

function failure(error) {
  const status = error instanceof BridgeError ? error.status : 502;
  const message = error instanceof Error ? error.message : String(error);
  return new Response(JSON.stringify({ error: { message, type: status === 400 ? "invalid_request_error" : "api_error" } }), {
    status: status >= 400 && status <= 599 ? status : 502,
    headers: jsonHeaders,
  });
}

function contentParts(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  return content.map((part) => {
    if (part.type === "text" && typeof part.text === "string") return { type: "text", text: part.text };
    if (part.type === "image_url") {
      const uri = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      const match = typeof uri === "string" && uri.match(imageData);
      if (!match) throw new BridgeError("Image input must be an inline PNG, JPEG, GIF, or WebP data URL", 400);
      return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
    }
    throw new BridgeError(`Unsupported message content part: ${part.type ?? "unknown"}`, 400);
  });
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");
}

function historyOf(messages) {
  const prior = messages.slice(0, -1).filter((message) => message.role !== "system" && message.role !== "developer");
  const rendered = prior.map((message) => ({
    role: message.role,
    content: textOf(message.content),
    ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call) => ({ name: call.function?.name, arguments: call.function?.arguments })) } : {}),
  }));
  let result = JSON.stringify(rendered);
  while (result.length > 60000 && rendered.length > 1) {
    rendered.shift();
    result = JSON.stringify(rendered);
  }
  return rendered.length ? `Earlier conversation (in order):\n${result}` : "";
}

function makeSystem(messages, toolChoice) {
  const instructions = messages.filter((message) => message.role === "system" || message.role === "developer")
    .map((message) => `[${message.role}] ${textOf(message.content)}`).join("\n\n");
  const history = historyOf(messages);
  const required = toolChoice === "required" ? "Use one of the provided custom tools before answering." : "";
  const system = [instructions || "You are a helpful assistant.", history, required].filter(Boolean).join("\n\n");
  if (system.length > 100000) throw new BridgeError("Conversation history exceeds DuMate's system prompt limit", 400);
  return system;
}

function customTools(inputTools, choice) {
  if (choice === "none") return [];
  if (!Array.isArray(inputTools)) return [];
  if (inputTools.length > 255) throw new BridgeError("DuMate supports at most 255 custom tools in this bridge", 400);
  let tools = inputTools.map((tool) => {
    if (tool.type !== "function" || !tool.function?.name) throw new BridgeError("Only function tools are supported", 400);
    const fn = tool.function;
    if (fn.name.length > 64 - customToolPrefix.length) throw new BridgeError(`Tool name is too long for DuMate: ${fn.name}`, 400);
    const schema = fn.parameters ?? { type: "object", properties: {} };
    if (schema.type !== "object") throw new BridgeError(`Tool ${fn.name} requires an object parameter schema`, 400);
    return { type: "custom", name: `${customToolPrefix}${fn.name}`, description: fn.description || fn.name, input_schema: schema };
  });
  if (typeof choice === "object" && choice.function?.name) {
    tools = tools.filter((tool) => tool.name === `${customToolPrefix}${choice.function.name}`);
    if (!tools.length) throw new BridgeError("Requested tool is not in the tool list", 400);
  }
  return tools;
}

function signature(key, session, event) {
  return createHmac("sha256", key).update(`${session}:${event}`).digest("base64url").slice(0, 16);
}

function makeCallId(key, session, event) {
  return `dm.${session}.${event}.${signature(key, session, event)}`;
}

function parseCallId(key, callId) {
  const match = /^dm\.([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(callId ?? "");
  if (!match) throw new BridgeError("Tool call ID was not issued by DuMate-bridge", 400);
  const expected = Buffer.from(signature(key, match[1], match[2]));
  const received = Buffer.from(match[3]);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw new BridgeError("Tool call ID failed validation", 400);
  }
  return { session: match[1], event: match[2] };
}

function requestPlan(body, key) {
  if (typeof body.model !== "string" || !body.model) throw new BridgeError("model is required", 400);
  if (!Array.isArray(body.messages) || !body.messages.length) throw new BridgeError("messages is required", 400);
  const last = body.messages.at(-1);
  if (last.role === "tool") {
    let index = body.messages.length - 1;
    while (index >= 0 && body.messages[index].role === "tool") index--;
    const results = body.messages.slice(index + 1).map((message) => {
      const id = parseCallId(key, message.tool_call_id);
      return { ...id, content: textOf(message.content) };
    });
    const sessions = new Set(results.map((item) => item.session));
    if (sessions.size !== 1) throw new BridgeError("Tool results refer to different DuMate sessions", 400);
    return {
      sessionId: results[0].session,
      events: results.map((item) => ({
        type: "user.custom_tool_result",
        custom_tool_use_id: item.event,
        content: [{ type: "text", text: item.content }],
      })),
    };
  }
  if (last.role !== "user") throw new BridgeError("The last message must be a user or tool message", 400);
  const parts = contentParts(last.content);
  if (!parts.length) throw new BridgeError("The user message is empty", 400);
  return {
    model: body.model,
    system: makeSystem(body.messages, body.tool_choice),
    tools: customTools(body.tools, body.tool_choice),
    events: [{ type: "user.message", content: parts }],
  };
}

function decodeSseData(lines) {
  const data = lines.join("\n");
  if (!data || data === "[DONE]") return undefined;
  try { return JSON.parse(data); }
  catch { return undefined; /* Ignore non-JSON heartbeat frames. */ }
}

async function* sseEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      let end;
      while ((end = /\r\n|\r|\n/.exec(buffer))) {
        if (end[0] === "\r" && end.index === buffer.length - 1 && !done) break;
        const line = buffer.slice(0, end.index);
        buffer = buffer.slice(end.index + end[0].length);
        if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        if (!line) {
          const event = decodeSseData(dataLines);
          if (event) yield event;
          dataLines = [];
        }
      }
      if (done) {
        if (buffer.startsWith("data:")) dataLines.push(buffer.slice(5).trimStart());
        const event = decodeSseData(dataLines);
        if (event) yield event;
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function* exchange(streamBody, session, key) {
  const fragments = new Map();
  let running = false;
  let observed = false;
  let toolObserved = false;
  let usage;
  for await (const event of sseEvents(streamBody)) {
    if (event.type === "session.status_running") running = true;
    if (event.type === "event_delta" && event.delta?.type === "content_delta" && event.delta.content?.type === "text") {
      const id = event.event_id ?? "unknown";
      const value = event.delta.content.text ?? "";
      fragments.set(id, (fragments.get(id) ?? "") + value);
      observed = true;
      if (value) yield { type: "text", text: value };
    }
    if (event.type === "agent.message") {
      const full = (event.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join("");
      const prior = fragments.get(event.id) ?? "";
      const tail = full.startsWith(prior) ? full.slice(prior.length) : full;
      fragments.set(event.id, full);
      observed = true;
      if (tail) yield { type: "text", text: tail };
    }
    if (event.type === "agent.custom_tool_use") {
      observed = true;
      toolObserved = true;
      yield {
        type: "tool",
        call: {
          id: makeCallId(key, session, event.id),
          type: "function",
          function: { name: event.name.startsWith(customToolPrefix) ? event.name.slice(customToolPrefix.length) : event.name, arguments: JSON.stringify(event.input ?? {}) },
        },
      };
    }
    if (event.type === "session.usage") usage = event.usage;
    if (event.type === "session.error") throw new BridgeError(event.error?.message ?? event.message ?? "DuMate session failed");
    if (event.type === "session.status_idle" && (running || observed)) {
      yield { type: "done", reason: toolObserved || event.stop_reason?.type === "requires_action" ? "tool_calls" : "stop", usage };
      return;
    }
    if (event.type === "session.status_terminated") throw new BridgeError("DuMate session terminated before answering");
  }
  throw new BridgeError("DuMate event stream closed before the turn finished");
}

function usageOf(value) {
  if (!value) return undefined;
  const prompt = value.input_tokens ?? 0;
  const completion = value.output_tokens ?? 0;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}

function chunk(id, model, delta, reason = null) {
  return { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: reason }] };
}

async function collect(api, stream, session, key, model) {
  let content = "";
  const calls = [];
  let done;
  try {
    for await (const item of exchange(stream, session, key)) {
      if (item.type === "text") content += item.text;
      if (item.type === "tool") calls.push(item.call);
      if (item.type === "done") done = item;
    }
    if (!done) throw new BridgeError("DuMate returned no completion");
    if (done.reason !== "tool_calls") await api.deleteSession(session);
    return new Response(JSON.stringify({
      id: `chatcmpl-${session}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message: { role: "assistant", content: content || null, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: calls.length ? "tool_calls" : "stop" }],
      ...(usageOf(done.usage) ? { usage: usageOf(done.usage) } : {}),
    }), { headers: jsonHeaders });
  } catch (error) {
    await api.interrupt(session);
    await api.deleteSession(session);
    return failure(error);
  }
}

function streamCompletion(api, upstream, session, key, model, abort, detach) {
  const encoder = new TextEncoder();
  const id = `chatcmpl-${session}`;
  let complete = false;
  const output = new ReadableStream({
    async start(controller) {
      const send = (value) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
      try {
        send(chunk(id, model, { role: "assistant", content: "" }));
        let toolIndex = 0;
        for await (const item of exchange(upstream, session, key)) {
          if (abort.signal.aborted) break;
          if (item.type === "text") send(chunk(id, model, { content: item.text }));
          if (item.type === "tool") send(chunk(id, model, { tool_calls: [{ index: toolIndex++, ...item.call }] }));
          if (item.type === "done") {
            complete = true;
            send(chunk(id, model, {}, item.reason));
            if (item.usage) send({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [], usage: usageOf(item.usage) });
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            if (item.reason !== "tool_calls") await api.deleteSession(session);
          }
        }
        if (!complete) throw new BridgeError("DuMate event stream closed before the turn finished");
        controller.close();
      } catch (error) {
        if (!abort.signal.aborted) {
          try { send({ error: { message: error.message ?? String(error), type: "api_error" } }); controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); }
          catch { /* The consumer may have cancelled. */ }
        }
        await api.interrupt(session);
        await api.deleteSession(session);
      } finally {
        detach();
      }
    },
    cancel() { abort.abort(); },
  });
  return new Response(output, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" } });
}

export function createChatFetch({ getKey, fetcher = fetch }) {
  return async (input, init = {}) => {
    let api;
    let session;
    let created = false;
    try {
      const url = new URL(input);
      if (url.origin !== new URL(BASE).origin || url.pathname !== `${new URL(BASE).pathname}/chat/completions`) {
        throw new BridgeError("DuMate-bridge only handles chat completions", 400);
      }
      const key = await getKey();
      if (!key) throw new BridgeError("DuMate API Key is missing", 401);
      const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body);
      let body;
      try { body = JSON.parse(raw); }
      catch { throw new BridgeError("Request body must be JSON", 400); }
      const plan = requestPlan(body, key);
      api = new DumateApi(key, fetcher);
      if (plan.sessionId) session = plan.sessionId;
      else { session = await api.createSession(plan.model, plan.system, plan.tools, init.signal); created = true; }
      const abort = new AbortController();
      const onAbort = () => abort.abort(init.signal.reason);
      if (init.signal?.aborted) onAbort();
      else init.signal?.addEventListener("abort", onAbort, { once: true });
      const detach = () => init.signal?.removeEventListener("abort", onAbort);
      const upstream = await api.subscribe(session, abort.signal);
      try { await api.send(session, plan.events, abort.signal); }
      catch (error) {
        await upstream.cancel().catch(() => {});
        detach();
        throw error;
      }
      if (body.stream) return streamCompletion(api, upstream, session, key, body.model, abort, detach);
      try { return await collect(api, upstream, session, key, body.model); }
      finally { detach(); }
    } catch (error) {
      if (created && api && session) await api.deleteSession(session);
      return failure(error);
    }
  };
}
