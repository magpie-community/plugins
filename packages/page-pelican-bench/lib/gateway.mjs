import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { MAX_OUTPUT_CHARS, normalizeModels } from "./core.mjs";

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

export function createGateway({ configDir, env = process.env, fetcher = fetch } = {}) {
  const dir = configDir || env.MAGPIE_CONFIG_DIR || (env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, "magpie") : join(homedir(), ".config", "magpie"));
  async function connection() {
    const settings = await jsonFile(join(dir, "settings.json"), {});
    const port = Number(settings.port ?? settings.gatewayPort ?? settings.listen);
    const configured = Number.isInteger(port) && port > 0 && port < 65_536 ? `127.0.0.1:${port}` : "";
    const base = localGateway(env.MAGPIE_ADDR || configured || "127.0.0.1:3425");
    let key = env.MAGPIE_API_KEY || env.MAGPIE_GATEWAY_KEY || "";
    if (!key) {
      const keys = await jsonFile(join(dir, "caller-keys.json"), []);
      key = Array.isArray(keys) ? keys.find((item) => typeof item?.secret === "string" && item.secret && item.disabled !== true)?.secret || "" : "";
    }
    const headers = { "content-type": "application/json", accept: "application/json" };
    if (key) headers.authorization = `Bearer ${key}`;
    return { base, headers };
  }
  return {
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
      signal.throwIfAborted();
      let response;
      try {
        response = await fetcher(`${base}/v1/chat/completions`, { method: "POST", headers,
          body: JSON.stringify({ model: model.id, messages: [{ role: "user", content: prompt }], stream: true }),
          signal, redirect: "error" });
      } catch (error) {
        signal.throwIfAborted();
        throw new Error("连接 Magpie 模型网关失败；可在 Magpie 用量页面检查上游状态。");
      }
      return parseChatResponse(response, { signal, onText });
    },
  };
}
