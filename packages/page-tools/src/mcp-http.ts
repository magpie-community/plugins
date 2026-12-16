import crypto from "node:crypto";
import { scrubSecrets, type RuntimeEnv } from "./config.ts";

export class JsonRpcError extends Error {
  constructor(public readonly code: number, message: string) {
    super(message);
    this.name = "JsonRpcError";
  }
}

export interface McpTextContent {
  type: "text";
  text: string;
}

export interface McpImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface McpAudioContent {
  type: "audio";
  data: string;
  mimeType: string;
}

export type McpContent = McpTextContent | McpImageContent | McpAudioContent;

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type McpToolHandler = (args: Record<string, unknown>) => Promise<{
  content: McpContent[];
  isError?: boolean;
}>;

export interface ActivityEntry {
  ts: string;
  server: string;
  tool: string;
  backend: string;
  durationMs: number;
  ok: boolean;
  summary: string;
}

const ACTIVITY_CAP = 100;

export class ActivityLog {
  private entries: ActivityEntry[] = [];

  constructor(private getEnv?: () => RuntimeEnv) {}

  record(entry: ActivityEntry): void {
    const env = this.getEnv?.();
    this.entries.push({
      ...entry,
      summary: scrubSecrets(entry.summary, [], env).slice(0, 500),
    });
    if (this.entries.length > ACTIVITY_CAP) {
      this.entries.splice(0, this.entries.length - ACTIVITY_CAP);
    }
  }

  recent(limit = 50): ActivityEntry[] {
    return this.entries.slice(-limit).reverse();
  }
}

export const activityLog = new ActivityLog();

const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export interface McpServerDef {
  serverName: string;
  serverVersion?: string;
  serverDescription?: string;
  instructions?: string | (() => string);
  tools: McpToolDef[];
  handlers: Record<string, McpToolHandler>;
  backendForTool?: (name: string, args: Record<string, unknown>, result?: { isError?: boolean }) => string;
  extraMethods?: Record<string, (params: any) => Promise<unknown>>;
  extraCapabilities?: () => Record<string, unknown>;
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function summarizeResult(result: { content: McpContent[]; isError?: boolean }): string {
  const parts: string[] = [];
  for (const c of result.content.slice(0, 3)) {
    if (c.type === "text") parts.push(c.text.slice(0, 300));
    else parts.push(`[${c.type} ${c.mimeType} ${c.data.length}b]`);
  }
  return parts.join(" | ").slice(0, 400);
}

export class McpHttpHandler {
  constructor(
    private def: McpServerDef,
    private activity: ActivityLog = activityLog,
    private getEnv?: () => RuntimeEnv,
  ) {}

  private async handleMessage(msg: any): Promise<any | null> {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      return jsonRpcError(msg?.id ?? null, -32600, "Invalid JSON-RPC 2.0 message");
    }
    const { method, id } = msg;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }

    if (method === "initialize") {
      const requested = msg.params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
      const instructions = typeof this.def.instructions === "function" ? this.def.instructions() : this.def.instructions;
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false }, ...(this.def.extraCapabilities ? this.def.extraCapabilities() : {}) },
        serverInfo: {
          name: this.def.serverName,
          version: this.def.serverVersion || "0.1.0",
          ...(this.def.serverDescription ? { description: this.def.serverDescription } : {}),
        },
        ...(instructions ? { instructions } : {}),
      });
    }

    if (method === "ping") {
      return jsonRpcResult(id, {});
    }

    if (method === "tools/list") {
      return jsonRpcResult(id, {
        tools: this.def.tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    }

    if (method === "tools/call") {
      const name = msg.params?.name;
      const args = (msg.params?.arguments && typeof msg.params.arguments === "object")
        ? msg.params.arguments as Record<string, unknown>
        : {};
      const handler = this.def.handlers[name];
      if (!handler) {
        return jsonRpcResult(id, {
          content: [{ type: "text", text: `Unknown tool: ${String(name)}` }],
          isError: true,
        });
      }
      const started = Date.now();
      let result: { content: McpContent[]; isError?: boolean };
      try {
        result = await handler(args);
      } catch (err) {
        const message = scrubSecrets(err instanceof Error ? err.message : String(err), [], this.getEnv?.());
        result = { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
      }
      const durationMs = Date.now() - started;
      this.activity.record({
        ts: new Date().toISOString(),
        server: this.def.serverName,
        tool: String(name),
        backend: this.def.backendForTool
          ? this.def.backendForTool(String(name), args, result)
          : this.def.serverName,
        durationMs,
        ok: !result.isError,
        summary: result.isError
          ? (result.content[0]?.type === "text" ? result.content[0].text.slice(0, 300) : "error")
          : summarizeResult(result),
      });
      return jsonRpcResult(id, {
        content: result.content,
        ...(result.isError ? { isError: true } : {}),
      });
    }

    if (typeof method === "string" && this.def.extraMethods && Object.prototype.hasOwnProperty.call(this.def.extraMethods, method)) {
      try {
        const result = await this.def.extraMethods[method](msg.params ?? {});
        return jsonRpcResult(id, result);
      } catch (err) {
        if (err instanceof JsonRpcError) {
          return jsonRpcError(id, err.code, scrubSecrets(err.message, [], this.getEnv?.()));
        }
        return jsonRpcError(id, -32603, scrubSecrets(err instanceof Error ? err.message : String(err), [], this.getEnv?.()));
      }
    }

    return jsonRpcError(id, -32601, `Method not found: ${String(method)}`);
  }

  async handleHttp(req: Request): Promise<Response> {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return Response.json(jsonRpcError(null, -32700, "Parse error"), { status: 400 });
    }
    const incomingSession = req.headers.get("mcp-session-id");
    const sessionId = incomingSession || crypto.randomBytes(16).toString("hex");
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Mcp-Session-Id": sessionId,
      "Cache-Control": "no-store",
    };

    if (Array.isArray(body)) {
      if (body.length === 0) {
        return Response.json(jsonRpcError(null, -32600, "Empty batch"), { status: 400, headers });
      }
      if (body.length > 20) {
        return Response.json(jsonRpcError(null, -32600, "Batch too large"), { status: 400, headers });
      }
      const out: any[] = [];
      for (const msg of body) {
        const r = await this.handleMessage(msg);
        if (r) out.push(r);
      }
      if (out.length === 0) {
        return new Response(null, { status: 202, headers });
      }
      return Response.json(out, { headers });
    }

    const result = await this.handleMessage(body);
    if (result === null) {
      return new Response(null, { status: 202, headers });
    }
    return Response.json(result, { headers });
  }
}
