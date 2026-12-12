import { readAdminKey, type FleetConfig } from "./config.ts";

export interface MagpieGatewayKey {
  id: string;
  name: string;
  models?: string[];
  mcp?: string[];
  off?: boolean;
  admin?: string;
}

export class MagpieAdminClient {
  constructor(private readonly cfg: FleetConfig) {}

  private authHeader(): string {
    const key = readAdminKey(this.cfg.adminKeyFile);
    if (!key) {
      throw new Error(`Magpie admin key unavailable at ${this.cfg.adminKeyFile}`);
    }
    return `Bearer ${key}`;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.cfg.magpieLocalUrl}/v1/magpie/admin${path}`;
    const headers: Record<string, string> = {
      Authorization: this.authHeader(),
    };
    let payload: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(url, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg = parsed?.error?.message || parsed?.error || `HTTP ${res.status}`;
      throw new Error(`Magpie admin ${method} ${path} failed: ${msg}`);
    }
    return parsed as T;
  }

  async listKeys(): Promise<MagpieGatewayKey[]> {
    const data = await this.request<{ keys?: MagpieGatewayKey[] }>("GET", "/gateway-keys");
    return Array.isArray(data?.keys) ? data.keys : [];
  }

  async createMcpOnlyKey(name: string, mcpServers: string[] = []): Promise<{ id: string; secret: string }> {
    const beforeIds = new Set((await this.listKeys()).map((k) => k.id));
    const added = await this.request<{ keys?: MagpieGatewayKey[]; secret?: string }>(
      "POST",
      "/gateway-keys/add-key",
      { name },
    );
    const secret = typeof added?.secret === "string" ? added.secret : "";
    if (!secret) {
      throw new Error(`Magpie admin add-key for ${name} returned no secret`);
    }
    const keys = Array.isArray(added?.keys) ? added.keys : [];
    const created =
      keys.find((k) => k.name === name && !beforeIds.has(k.id)) ||
      [...keys].reverse().find((k) => k.name === name);
    if (!created?.id) {
      throw new Error(`Magpie admin add-key for ${name} did not include created key ID`);
    }
    // "-" is magpie's access.NoModels sentinel: blocks all LLM model access.
    // Leave the key's MCP list unset by default so the hub exposes every Library
    // MCP server; restrict to specific Library servers/tools only when configured.
    try {
      await this.request("POST", "/gateway-keys/models-key", {
        key: created.id,
        models: ["-"],
      });
      if (mcpServers.length > 0) {
        await this.restrictToMcpServers(created.id, mcpServers);
      }
    } catch (err) {
      await this.removeKey(created.id).catch(() => {});
      throw err;
    }
    return { id: created.id, secret };
  }

  async restrictToMcpServers(id: string, servers: string[]): Promise<void> {
    if (!id || servers.length === 0) {
      throw new Error("restrictToMcpServers requires a key id and at least one Library server entry");
    }
    await this.request("POST", "/gateway-keys/mcp-key", {
      key: id,
      mcp: servers,
    });
  }

  async removeKey(id: string): Promise<void> {
    if (!id) return;
    try {
      await this.request("POST", "/gateway-keys/remove-key", { key: id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/not found|unknown key|no such/i.test(msg)) return;
      throw err;
    }
  }
}
