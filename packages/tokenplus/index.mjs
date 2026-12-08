import { balanceSignIn, usage } from "./balance.mjs";

const ID = "tokenplus";
const ORIGIN = "https://api.tokenplus.cn";
const API = `${ORIGIN}/v1`;
const CHAT = "@ai-sdk/openai-compatible";
const MESSAGES = "@ai-sdk/anthropic";
const RESPONSES = "@ai-sdk/openai";
const PAGE_SIZE = 1000;
const CHAT_PATHS = new Set(["/v1/chat/completions", "/v1/messages", "/v1/responses"]);

function keyOf(auth) {
  const key = auth?.type === "api" ? auth.key : auth?.type === "oauth" ? auth.apiKey : undefined;
  return typeof key === "string" ? key.trim() : "";
}

function modelOf(entry) {
  const id = entry?.id;
  if (typeof id !== "string" || !id.trim()) return null;
  const input = Array.isArray(entry.architecture?.input_modalities)
    ? entry.architecture.input_modalities
    : [];
  const parameters = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : null;
  const inputModalities = Object.fromEntries(
    ["image", "audio", "video", "pdf"].filter((kind) => input.includes(kind)).map((kind) => [kind, true]),
  );

  return {
    id,
    name: typeof entry.name === "string" && entry.name.trim() ? entry.name : id,
    api: { id, npm: CHAT, url: API },
    also: [MESSAGES, RESPONSES],
    limit: { context: Number.isSafeInteger(entry.context_length) && entry.context_length > 0 ? entry.context_length : 0, output: 0 },
    capabilities: {
      input: { text: true, ...inputModalities },
      output: { text: true },
      attachment: Object.keys(inputModalities).length > 0,
      toolcall: parameters === null || parameters.includes("tools") || parameters.includes("tool_choice"),
      reasoning: parameters?.some((name) => name === "reasoning" || name === "reasoning_effort") ?? false,
    },
  };
}

async function listModels(key, signal) {
  const timeout = AbortSignal.timeout(10_000);
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const models = new Map();
  let offset = 0;

  // 按本地计算的偏移量翻页，密钥始终只发往官方模型接口。
  for (let page = 0; page < 20; page += 1) {
    const url = new URL(`${API}/models`);
    url.search = new URLSearchParams({ output_modalities: "text", limit: String(PAGE_SIZE), offset: String(offset) });
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      redirect: "error",
      signal: abort,
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error(`TokenPlus 模型列表请求失败（HTTP ${response.status}）`);
      // TokenPlus 也会对超出预算的有效密钥返回 403。
      if (response.status === 401) error.signIn = "expired";
      throw error;
    }
    const result = await response.json().catch(() => {
      abort.throwIfAborted();
      throw new Error("TokenPlus 模型列表返回了无效 JSON");
    });
    if (!Array.isArray(result?.data)) throw new Error("TokenPlus 模型列表缺少 data 数组");
    const previousSize = models.size;
    for (const entry of result.data) {
      const model = modelOf(entry);
      if (model) models.set(model.id, model);
    }

    offset += result.data.length;
    const total = result.total_count;
    const more = Boolean(result.links?.next) || (Number.isSafeInteger(total) && total >= 0
      ? offset < total
      : result.data.length >= PAGE_SIZE);
    if (!more) return Object.fromEntries(models);
    if (models.size === previousSize) throw new Error("TokenPlus 模型列表分页未返回新模型");
  }
  throw new Error("TokenPlus 模型列表超过分页上限");
}

function signedFetch(key) {
  return async (input, init) => {
    const request = new Request(input, init);
    const incoming = new URL(request.url);
    if (request.method !== "POST" || !CHAT_PATHS.has(incoming.pathname)) {
      return Response.json({ error: { message: "TokenPlus 插件不支持此请求路径" } }, { status: 404 });
    }

    const url = new URL(incoming.pathname, ORIGIN);
    const headers = new Headers();
    for (const name of ["accept", "content-type", "idempotency-key"]) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    if (incoming.pathname === "/v1/messages") {
      headers.set("x-api-key", key);
      headers.set("anthropic-version", request.headers.get("anthropic-version") ?? "2023-06-01");
      if (request.headers.has("anthropic-beta")) headers.set("anthropic-beta", request.headers.get("anthropic-beta"));
      if (incoming.searchParams.has("beta")) url.searchParams.set("beta", incoming.searchParams.get("beta"));
    } else {
      headers.set("authorization", `Bearer ${key}`);
    }

    return fetch(url, {
      method: "POST",
      headers,
      body: request.body,
      duplex: "half",
      redirect: "error",
      signal: request.signal,
    });
  };
}

export async function TokenPlusPlugin() {
  return {
    async config(config) {
      config.provider ??= {};
      config.provider[ID] ??= { name: "TokenPlus", npm: CHAT, api: API, models: {} };
    },
    auth: {
      provider: ID,
      // 一个入口分两步：先填项目 Key，再选择是否登录网页读余额（可跳过）。
      methods: [balanceSignIn()],
      usage,
      async loader(getAuth) {
        const key = keyOf(await getAuth());
        return key ? { baseURL: API, apiKey: key, fetch: signedFetch(key) } : {};
      },
    },
    provider: {
      id: ID,
      async models(provider, { auth, signal } = {}) {
        const key = keyOf(auth);
        return key ? listModels(key, signal) : (provider.models ?? {});
      },
    },
  };
}
