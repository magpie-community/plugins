import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { loopbackFetch } from "./loopback.mjs";
import { MAX_OUTPUT_CHARS, normalizeModels } from "./core.mjs";

export const PELICAN_USER_AGENT = "magpie-pelican-bench/0.2.6";
export const PELICAN_INSTRUCTIONS = "Create a self-contained HTML or SVG animation. "
  + "Follow the user's requirements and return the complete document as your final answer. "
  + "This is a single-turn generation task. No terminal, filesystem, network or tools are available.";

export function normalizeRequestMode(value = "chat") {
  // Upgrade 0.2.4's stored mode without retaining its client identity. This only
  // changes request construction, never monitor settings, history or artwork.
  if (value === "codex") return "responses";
  if (!["chat", "responses"].includes(value)) throw new Error("requestMode 只支持 chat 或 responses。");
  return value;
}

export function localGateway(value) {
  let text = String(value || "").trim();
  if (!text) return "";
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  const url = new URL(text);
  if (["0.0.0.0", "[::]"].includes(url.hostname)) url.hostname = "127.0.0.1";
  if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("只允许连接本机 Magpie 网关，不会把网关密钥发送到远程地址。");
  }
  return url.origin;
}

async function jsonFile(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error("无法读取 Magpie 网关配置；请检查服务账号权限和配置格式。");
  }
}

function contentText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("");
  return "";
}

function usageOf(value) {
  if (!value || typeof value !== "object") return null;
  const out = {};
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
    if (Number.isFinite(value[key]) && value[key] >= 0) out[key] = value[key];
  }
  for (const [source, target] of [["input_tokens", "prompt_tokens"], ["output_tokens", "completion_tokens"]]) {
    if (Number.isFinite(value[source]) && value[source] >= 0) out[target] = value[source];
  }
  if (out.total_tokens === undefined && out.prompt_tokens !== undefined && out.completion_tokens !== undefined) {
    out.total_tokens = out.prompt_tokens + out.completion_tokens;
  }
  return Object.keys(out).length ? out : null;
}

// Classify, never echo: upstream error bodies can contain request headers,
// credentials, account names, or internal URLs. Only these fixed hints leave
// the server. Unknown details stay in Magpie's own usage/log diagnostics.
export function gatewayFailure(value, status = 0, streaming = false) {
  const detail = typeof value === "string" ? value : [value?.code, value?.type, value?.message].filter((v) => typeof v === "string").join(" ");
  const message = detail.slice(0, 4096).toLowerCase();
  let hint = "请在 Magpie 用量页面查看详情。";
  if (/loop detected|looped back|请求回环/.test(message)) hint = "上游检测到请求回环；需检查供应商转发链路，重复重试不一定能解决。";
  else if (/context.{0,25}(window|length|limit)|maximum context|too many tokens|105 model turns|达到上限|压缩上下文/.test(message)) hint = "上游上下文或会话轮数达到上限；请检查供应商会话状态。";
  else if (status === 429 || /rate.?limit|too many requests|并发已满|限流/.test(message)) hint = "供应商限流或并发已满；可降低并发，稍后手动重试。";
  else if (status === 401 || status === 403 || /unauthorized|invalid api.?key|authentication|未登录|登录态失效/.test(message)) hint = "认证失败或登录态失效；请在 Magpie 检查供应商和网关调用权限。";
  else if (/insufficient|quota|credit|balance|余额不足|额度不足/.test(message)) hint = "供应商余额或额度不足；请在 Magpie 检查可用额度。";
  else if (/timed? ?out|timeout|超时/.test(message)) hint = "上游响应超时；可以稍后重试。";
  else if (/connection.{0,30}(lost|reset|closed)|econnreset|mid-reply|stream failed|连接中断/.test(message)) hint = "上游连接或响应流中断；可以稍后重试。";
  else if (/unavailable|overload|busy|temporarily|暂时不可用/.test(message)) hint = "上游服务暂时不可用；可以稍后重试。";
  return new Error(`${streaming ? "Magpie 在生成中报告错误" : "Magpie 报告模型调用错误"}${status ? `（HTTP ${status}）` : ""}。${hint}`);
}

export async function parseChatResponse(response, { onText = () => {}, signal } = {}) {
  if (!response.ok) {
    // HTTP status alone remains useful and never surfaces a raw upstream body.
    await response.body?.cancel();
    throw gatewayFailure("", response.status);
  }
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Magpie 返回空响应。");
    const decoder = new TextDecoder();
    let body = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        body += decoder.decode(value, { stream: true });
        if (body.length > MAX_OUTPUT_CHARS + 65_536) throw new Error("网关响应超过安全上限。");
      }
      body += decoder.decode();
      let data;
      try { data = JSON.parse(body); } catch { throw new Error("Magpie 没有返回有效的模型响应。"); }
      if (data.error) throw gatewayFailure(data.error);
      const choice = data.choices?.[0];
      if (!choice) throw new Error("Magpie 返回的响应中没有模型结果。");
      const text = contentText(choice.message?.content);
      if (text.length > MAX_OUTPUT_CHARS) throw new Error("模型输出超过安全上限。");
      onText(text);
      return { finishReason: choice.finish_reason ?? null, usage: usageOf(data.usage) };
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Magpie 返回空响应流。");
  const decoder = new TextDecoder();
  let buffer = "";
  let lines = [];
  let eventSize = 0;
  let receivedDone = false;
  let finishReason = null;
  let usage = null;
  let outputSize = 0;
  function event() {
    if (!lines.length) return;
    const data = lines.join("\n");
    lines = [];
    eventSize = 0;
    if (data.trim() === "[DONE]") { receivedDone = true; return; }
    let chunk;
    try { chunk = JSON.parse(data); } catch { throw new Error("Magpie 响应流含有无效的数据片段。"); }
    if (chunk.error) throw gatewayFailure(chunk.error, Number.isInteger(chunk.error?.status) ? chunk.error.status : 0, true);
    const choice = chunk.choices?.find((item) => item.index === 0) ?? chunk.choices?.[0];
    const text = contentText(choice?.delta?.content ?? choice?.message?.content);
    outputSize += text.length;
    if (outputSize > MAX_OUTPUT_CHARS) throw new Error("模型输出超过安全上限。");
    if (text) onText(text);
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (chunk.usage) usage = usageOf(chunk.usage);
  }
  function line(value) {
    const text = value.replace(/\r$/, "");
    if (!text) event();
    else if (text.startsWith("data:")) {
      eventSize += text.length;
      if (eventSize > MAX_OUTPUT_CHARS + 65_536) throw new Error("Magpie 响应流事件超过上限。");
      lines.push(text.slice(5).replace(/^ /, ""));
    }
  }
  try {
    while (!receivedDone) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_OUTPUT_CHARS + 65_536) throw new Error("Magpie 响应流数据片段超过上限。");
      let index;
      while ((index = buffer.indexOf("\n")) !== -1) {
        line(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) line(buffer);
    event();
    signal?.throwIfAborted();
    if (!receivedDone && !finishReason) throw new Error("模型响应流提前中断；没有收到结束标记，未将结果视为成功。");
    return { finishReason, usage };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Single-turn Responses parser: no terminal, filesystem or tool executor.
export async function parseResponsesResponse(response, { onText = () => {}, signal } = {}) {
  if (!response.ok) {
    await response.body?.cancel();
    throw gatewayFailure("", response.status);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Magpie 返回空响应。");
  const decoder = new TextDecoder();
  const limit = MAX_OUTPUT_CHARS + 65_536;
  const parts = new Map();
  let output = "";
  let completed = false;
  let usage = null;
  const stopped = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", stopped, { once: true });
  function emit(text) {
    if (output.length + text.length > MAX_OUTPUT_CHARS) throw new Error("模型输出超过安全上限。");
    output += text;
    if (text) onText(text);
  }
  function partKey(chunk) {
    const indices = [chunk.output_index ?? 0, chunk.content_index ?? 0];
    if (indices.some((index) => !Number.isInteger(index) || index < 0 || index > 1024)) {
      throw new Error("Magpie 响应流含有无效的文本序号。");
    }
    const key = indices.join(":");
    if (!parts.has(key) && parts.size >= 128) throw new Error("Magpie 响应文本片段超过上限。");
    return key;
  }
  function textPart(chunk, text, snapshot = false) {
    if (typeof text !== "string") throw new Error("Magpie 响应流含有无效的文本片段。");
    const key = partKey(chunk);
    const previous = parts.get(key) || "";
    if (snapshot && !text.startsWith(previous)) throw new Error("模型流式响应与最终响应不一致，未将结果视为成功。");
    const suffix = snapshot ? text.slice(previous.length) : text;
    parts.set(key, snapshot ? text : previous + text);
    emit(suffix);
  }
  function finalText(value) {
    if (!Array.isArray(value?.output)) return null;
    const texts = [];
    for (const item of value.output) {
      if (item?.type !== "message" || item.role !== "assistant" || !Array.isArray(item.content)) continue;
      for (const part of item.content) {
        if (part?.type === "refusal") throw new Error("模型拒绝了本次生成，未将结果视为成功。");
        if (part?.type === "output_text") {
          if (typeof part.text !== "string") throw new Error("Magpie 返回了无效的模型文本。");
          texts.push(part.text);
        }
      }
    }
    return texts.join("");
  }
  function terminal(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Magpie 返回了无效的完成事件。");
    if (value?.error) throw gatewayFailure(value.error, 0, true);
    if (value.status !== "completed" || !Array.isArray(value.output)) {
      throw new Error("模型响应未完整结束；可能达到输出上限或生成被中断，未将结果视为成功。");
    }
    const text = finalText(value);
    if (text !== null) {
      if (!text.startsWith(output)) throw new Error("模型流式响应与最终响应不一致，未将结果视为成功。");
      emit(text.slice(output.length));
    }
    usage = usageOf(value?.usage);
    completed = true;
  }
  function event(data, name) {
    if (!data || data.trim() === "[DONE]") return; // not a Responses completion
    let chunk;
    try { chunk = JSON.parse(data); } catch { throw new Error("Magpie 响应流含有无效的数据片段。"); }
    if (!chunk || typeof chunk !== "object" || Array.isArray(chunk)) throw new Error("Magpie 响应流格式不正确。");
    const type = chunk.type || name;
    if (chunk.error || type === "error" || type === "response.failed") {
      throw gatewayFailure(chunk.error || chunk.response?.error || chunk, 0, true);
    }
    if (type === "response.incomplete") throw new Error("模型响应未完整结束；可能达到输出上限，未将结果视为成功。");
    if (type === "response.refusal.delta" || type === "response.refusal.done") {
      throw new Error("模型拒绝了本次生成，未将结果视为成功。");
    }
    if (type === "response.output_text.delta") textPart(chunk, chunk.delta);
    else if (type === "response.output_text.done") textPart(chunk, chunk.text, true);
    else if (type === "response.output_item.done" && chunk.item?.type === "message" && chunk.item.role === "assistant") {
      for (const [index, part] of (chunk.item.content || []).entries()) {
        if (part?.type === "refusal") throw new Error("模型拒绝了本次生成，未将结果视为成功。");
        if (part?.type === "output_text") textPart({ ...chunk, content_index: index }, part.text, true);
      }
    } else if (type === "response.completed") terminal(chunk.response);
  }
  try {
    signal?.throwIfAborted();
    if (!response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
      let body = "";
      while (true) {
        signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        body += decoder.decode(value, { stream: true });
        if (body.length > limit) throw new Error("网关响应超过安全上限。");
      }
      body += decoder.decode();
      if (body.length > limit) throw new Error("网关响应超过安全上限。");
      let data;
      try { data = JSON.parse(body); } catch { throw new Error("Magpie 没有返回有效的模型响应。"); }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Magpie 模型响应格式不正确。");
      if (data.error) throw gatewayFailure(data.error);
      if (data.status !== "completed" || !Array.isArray(data.output)) throw new Error("模型响应未完整结束；未将结果视为成功。");
      terminal(data);
    } else {
      let buffer = "";
      let lines = [];
      let name = "";
      let size = 0;
      function dispatch() {
        const data = lines.join("\n");
        const type = name;
        lines = []; name = ""; size = 0;
        event(data, type);
      }
      function line(value) {
        const text = value.replace(/\r$/, "");
        if (!text) { dispatch(); return; }
        size += text.length;
        if (size > limit) throw new Error("Magpie 响应流事件超过上限。");
        if (text.startsWith("data:")) lines.push(text.slice(5).replace(/^ /, ""));
        else if (text.startsWith("event:")) name = text.slice(6).trim();
      }
      while (!completed) {
        signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > limit) throw new Error("Magpie 响应流数据片段超过上限。");
        let index;
        while (!completed && (index = buffer.indexOf("\n")) !== -1) {
          line(buffer.slice(0, index));
          buffer = buffer.slice(index + 1);
        }
      }
      if (!completed) {
        buffer += decoder.decode();
        if (buffer) line(buffer);
        dispatch();
      }
    }
    signal?.throwIfAborted();
    if (!completed) throw new Error("模型响应流提前中断；没有收到 response.completed，未将结果视为成功。");
    return { finishReason: "stop", usage };
  } finally {
    signal?.removeEventListener("abort", stopped);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Only an explicit gatewayKeyName selection failure is a client-fixable 400;
// every other gateway error stays opaque to the HTTP handler.
function selectionError(message) { return Object.assign(new Error(message), { status: 400 }); }

export function createGateway({ configDir, env = process.env, fetcher = loopbackFetch, requestMode = "chat", gatewayKeyName } = {}) {
  const mode = normalizeRequestMode(requestMode);
  // Unknown old User-Agent options are deliberately not read or forwarded.
  // Only an unset/empty selector permits the documented first-enabled default.
  const selectedGatewayKeyName = gatewayKeyName === undefined || gatewayKeyName === ""
    ? env.MAGPIE_GATEWAY_KEY_NAME : gatewayKeyName;
  const dir = configDir || env.MAGPIE_CONFIG_DIR || (env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, "magpie") : join(homedir(), ".config", "magpie"));
  async function connection() {
    const settings = await jsonFile(join(dir, "settings.json"), {});
    const port = Number(settings.port ?? settings.gatewayPort ?? settings.listen);
    const configured = Number.isInteger(port) && port > 0 && port < 65_536 ? `127.0.0.1:${port}` : "";
    const base = localGateway(env.MAGPIE_ADDR || configured || "127.0.0.1:3425");
    let key = env.MAGPIE_API_KEY || env.MAGPIE_GATEWAY_KEY || "";
    if (!key) {
      const keys = await jsonFile(join(dir, "caller-keys.json"), []);
      const enabled = Array.isArray(keys) ? keys.filter((item) => item && item.disabled !== true && item.enabled !== false) : [];
      if (selectedGatewayKeyName !== undefined && selectedGatewayKeyName !== "") {
        if (typeof selectedGatewayKeyName !== "string" || !selectedGatewayKeyName.trim()) {
          throw selectionError("gatewayKeyName 必须为非空的精确调用密钥名。");
        }
        const matches = enabled.filter((item) => item.name === selectedGatewayKeyName);
        if (matches.length !== 1 || typeof matches[0]?.secret !== "string" || !matches[0].secret) {
          throw selectionError("指定的 Magpie 调用密钥名不存在、未启用或不唯一；请核对 gatewayKeyName。");
        }
        key = matches[0].secret;
      } else {
        key = enabled.find((item) => typeof item.secret === "string" && item.secret)?.secret || "";
      }
    }
    const headers = { "content-type": "application/json", accept: "application/json", "user-agent": PELICAN_USER_AGENT };
    if (key) headers.authorization = `Bearer ${key}`;
    return { base, headers };
  }
  return {
    requestMode: mode,
    async listModels() {
      const { base, headers } = await connection();
      let response;
      try { response = await fetcher(`${base}/v1/models`, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) }); }
      catch { throw new Error("无法连接本机 Magpie 网关；请确认网关正在运行。"); }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`模型目录读取失败（HTTP ${response.status}）；请检查 Magpie 网关及调用密钥权限。`);
      }
      let payload;
      try { payload = await response.json(); } catch { throw new Error("Magpie 模型目录不是有效的 JSON。"); }
      return normalizeModels(payload);
    },
    async generate({ model, prompt, signal, onText }) {
      const { base, headers } = await connection();
      signal?.throwIfAborted();
      const session = randomUUID();
      const requestHeaders = { ...headers, accept: "text/event-stream", "x-magpie-session": session };
      const responses = mode === "responses";
      const body = responses ? { model: model.id,
        input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: PELICAN_INSTRUCTIONS }] },
          { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] }],
        tools: [], tool_choice: "auto", parallel_tool_calls: false, store: false, stream: true,
      } : { model: model.id, messages: [{ role: "user", content: prompt }], stream: true };
      let response;
      try {
        response = await fetcher(`${base}/v1/${responses ? "responses" : "chat/completions"}`, { method: "POST", headers: requestHeaders,
          body: JSON.stringify(body),
          signal, redirect: "error" });
      } catch (error) {
        signal?.throwIfAborted();
        throw new Error("连接 Magpie 模型网关失败；可在 Magpie 用量页面检查上游状态。");
      }
      // Never silently retry a rejected request: it could bill twice.
      return responses ? parseResponsesResponse(response, { signal, onText }) : parseChatResponse(response, { signal, onText });
    },
  };
}
