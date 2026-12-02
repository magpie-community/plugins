import { createHash } from "node:crypto";

export const BASE = "https://api.dumate.cn/api/dma/v1";
export const validModelId = (id) => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,159}$/.test(id);
// /models currently omits context limits. Magpie needs a routing estimate to
// avoid rejecting a prompt before the request reaches DuMate.
export const DEFAULT_CONTEXT = 128000;
const OFF = { type: "agent_toolset_20260401", default_config: { enabled: false } };
const resources = new Map();

export class BridgeError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export class DumateApi {
  constructor(key, fetcher = fetch) {
    this.key = key;
    this.fetcher = fetcher;
    this.identity = createHash("sha256").update(key).digest("hex").slice(0, 16);
  }

  async request(method, path, body, signal) {
    const response = await this.fetcher(`${BASE}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.key}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      redirect: "error",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
    });
    if (!response.ok) {
      const raw = await response.text();
      let message = raw.slice(0, 500);
      try {
        const value = JSON.parse(raw);
        message = value.error?.message ?? value.message ?? value.error ?? message;
      } catch { /* DuMate can also return plain text. */ }
      throw new BridgeError(`DuMate ${response.status}: ${message}`, response.status);
    }
    if (method === "DELETE" || response.status === 204) return undefined;
    return response.json();
  }

  async *pages(path, signal) {
    let page;
    do {
      const url = new URL(`${BASE}${path}`);
      url.searchParams.set("limit", "100");
      if (page) url.searchParams.set("page", page);
      const result = await this.request("GET", `${url.pathname.replace("/api/dma/v1", "")}${url.search}`, undefined, signal);
      for (const item of result.data ?? []) yield item;
      page = result.next_page;
    } while (page);
  }

  async resources(signal) {
    const label = `DuMate-bridge-${this.identity}`;
    if (!resources.has(this.identity)) {
      const pending = (async () => {
        let agent;
        for await (const item of this.pages("/agents", signal)) {
          if (item.name === label && !item.archived_at) { agent = item; break; }
        }
        agent ??= await this.request("POST", "/agents", {
          name: label,
          system: "You are a helpful assistant.",
          tools: [OFF],
          metadata: { created_by: "DuMate-bridge" },
        }, signal);
        let environment;
        for await (const item of this.pages("/environments", signal)) {
          if (item.name === label && !item.archived_at) { environment = item; break; }
        }
        environment ??= await this.request("POST", "/environments", {
          name: label,
          config: { type: "cloud" },
          metadata: { created_by: "DuMate-bridge" },
        }, signal);
        return { agentId: agent.id, environmentId: environment.id };
      })();
      resources.set(this.identity, pending);
      pending.catch(() => resources.delete(this.identity));
    }
    return resources.get(this.identity);
  }

  async createSession(model, system, tools, signal) {
    const { agentId, environmentId } = await this.resources(signal);
    const result = await this.request("POST", "/sessions", {
      agent: {
        type: "agent_with_overrides",
        id: agentId,
        model,
        system,
        tools: [OFF, ...tools],
      },
      environment_id: environmentId,
      title: "Magpie chat",
    }, signal);
    return result.id;
  }

  async subscribe(sessionId, signal) {
    const response = await this.fetcher(`${BASE}/sessions/${encodeURIComponent(sessionId)}/events/stream?event_deltas[]=agent.message`, {
      headers: { authorization: `Bearer ${this.key}`, accept: "text/event-stream" },
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      throw new BridgeError(`DuMate event stream returned ${response.status}`, response.status);
    }
    if (!response.body) throw new BridgeError("DuMate event stream has no body");
    return response.body;
  }

  send(sessionId, events, signal) {
    return this.request("POST", `/sessions/${encodeURIComponent(sessionId)}/events`, { events }, signal);
  }

  async deleteSession(sessionId) {
    try { await this.request("DELETE", `/sessions/${encodeURIComponent(sessionId)}`); }
    catch { /* Session cleanup must not mask the model response. */ }
  }

  async interrupt(sessionId) {
    try { await this.send(sessionId, [{ type: "user.interrupt" }]); }
    catch { /* The session may already have stopped. */ }
  }
}

export async function modelCatalog(api) {
  const models = Object.create(null);
  for await (const item of api.pages("/models")) {
    if (validModelId(item.id)) models[item.id] = modelEntry(item);
  }
  if (!Object.keys(models).length) throw new BridgeError("DuMate returned no models");
  return models;
}

export function modelEntry(item) {
  return {
    id: item.id,
    name: item.id,
    tool_call: true,
    reasoning: false,
    limit: { context: DEFAULT_CONTEXT, output: 8192 },
    modalities: { input: ["text"], output: ["text"] },
  };
}
