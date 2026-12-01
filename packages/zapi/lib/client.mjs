export const SITE = "https://api.zicc.cc";
export const PROVIDER = "zapi-connect";
export const VERSION = "0.6.0-rc.5";

export class SiteError extends Error {
  constructor(message, status = 0, code = "") {
    super(message); this.name = "SiteError"; this.status = status; this.code = code;
    if (status === 401) this.signIn = "expired";
  }
}

export function safeMessage(message) {
  return String(message || "请求失败")
    .replace(/(?:sk-|sess-)[A-Za-z0-9_-]{8,}/g, "[密钥已隐藏]")
    .replace(/Bearer\s+\S+/gi, "Bearer [已隐藏]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[令牌已隐藏]")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[邮箱已隐藏]")
    .slice(0, 350);
}

export class ZapiClient {
  constructor({ fetchImpl = globalThis.fetch, origin = SITE, timeoutMs = 10000 } = {}) {
    this.fetch = fetchImpl;
    this.origin = origin.replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
  }
  async request(route, { token, method = "GET", body, signal, apiKey } = {}) {
    if (!route.startsWith("/") || route.startsWith("//")) throw new SiteError("请求路径无效");
    const headers = new Headers({ accept: "application/json" });
    headers.set("user-agent", `magpie-zapi/${VERSION}`);
    if (token) { headers.set("authorization", `Bearer ${token}`); headers.set("X-User-UI-Request", "true"); }
    if (apiKey) headers.set("authorization", `Bearer ${apiKey}`);
    if (body !== undefined) headers.set("content-type", "application/json");
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const timer = AbortSignal.timeout(this.timeoutMs);
      try {
        response = await this.fetch(`${this.origin}${route}`, {
          method, headers, body: body === undefined ? undefined : JSON.stringify(body),
          signal: signal ? AbortSignal.any([timer, signal]) : timer, redirect: "error",
          // Bun: avoid stale pooled sockets without replaying a charged POST.
          keepalive: false,
        });
        break;
      } catch (error) {
        if (signal?.aborted) throw error;
        // Only idempotent reads retry. A login, refresh or check-in might have
        // completed before a socket reset, so never submit those twice here.
        if (method === "GET" && attempt === 0) continue;
        throw new SiteError("Z-API 暂时无法连接，请稍后重试");
      }
    }
    const envelope = await response.json().catch(() => null);
    if (!response.ok || envelope?.code !== undefined && envelope.code !== 0) {
      throw new SiteError(safeMessage(envelope?.message || envelope?.error?.message || `Z-API 返回 ${response.status}`), response.status, envelope?.reason || envelope?.code || "");
    }
    if (envelope === null) throw new SiteError("Z-API 返回了无法识别的内容", response.status);
    return envelope?.code !== undefined ? envelope.data : envelope;
  }
  login(inputs, signal) {
    if (inputs.temporary_token && inputs.code) {
      return this.request("/api/v1/auth/login/2fa", { method: "POST", body: { temp_token: inputs.temporary_token, totp_code: inputs.code }, signal });
    }
    return this.request("/api/v1/auth/login", { method: "POST", body: { email: inputs.email, password: inputs.password }, signal });
  }
  refresh(token, signal) { return this.request("/api/v1/auth/refresh", { method: "POST", body: { refresh_token: token }, signal }); }
  me(token, signal) { return this.request("/api/v1/auth/me", { token, signal }); }
  async keys(token, signal) {
    const all = [];
    const seen = new Set();
    for (let page = 1; page <= 100; page++) {
      const data = await this.request(`/api/v1/keys?page=${page}&page_size=100`, { token, signal });
      const items = Array.isArray(data) ? data : data.items;
      if (!Array.isArray(items)) throw new SiteError("密钥目录格式改变，已保留上次结果");
      for (const key of items) if (!seen.has(key.id)) { seen.add(key.id); all.push(key); }
      if (Array.isArray(data) || data.pages && page >= data.pages || data.total !== undefined && all.length >= data.total || !items.length) return all;
    }
    throw new SiteError("密钥目录超过安全分页上限，未用不完整目录覆盖缓存");
  }
  groups(token, signal) { return this.request("/api/v1/groups/available", { token, signal }); }
  rates(token, signal) { return this.request("/api/v1/groups/rates", { token, signal }); }
  settings(signal) { return this.request("/api/v1/settings/public", { signal }); }
  monitors(signal) { return this.request("/api/v1/public/channel-monitors", { signal }); }
  checkinStatus(token, signal) { return this.request("/api/v1/checkin/status", { token, signal }); }
  claim(token, signal) { return this.request("/api/v1/checkin/claim", { token, method: "POST", body: {}, signal }); }
  async models(key, signal) {
    const result = await this.request("/v1/models", { apiKey: key.key, signal });
    const list = Array.isArray(result) ? result : result.data ?? result.models;
    if (!Array.isArray(list)) throw new SiteError("模型目录格式改变，已保留上次目录");
    return list;
  }
}
