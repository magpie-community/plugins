import { scrubSecrets } from "../config.ts";

export interface McpToolCallResult {
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  isError?: boolean;
}

// Minimal Streamable HTTP MCP client. Speaks JSON + SSE framed responses and
// never logs secrets.
export async function callMcpTool(
  baseUrl: string,
  toolName: string,
  args: Record<string, unknown>,
  opts: { token?: string; timeoutMs: number },
): Promise<McpToolCallResult> {
  const headers = (session?: string | null): Record<string, string> => ({
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    ...(session ? { "Mcp-Session-Id": session } : {}),
  });

  const rpc = async (body: Record<string, unknown>, session: string | null) => {
    const res = await fetch(baseUrl, {
      method: "POST",
      headers: headers(session),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    const sid = res.headers.get("mcp-session-id") || session;
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status}: ${scrubSecrets(text.slice(0, 200), opts.token ? [opts.token] : [])}`);
    }
    const ct = res.headers.get("content-type") || "";
    let msg: any = null;
    const wantId = (body as any).id;
    if (wantId !== undefined) {
      const candidates = ct.includes("text/event-stream")
        ? text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim())
        : [text];
      for (const part of candidates) {
        if (!part) continue;
        try {
          const parsed = JSON.parse(part);
          if (parsed && parsed.id === wantId) msg = parsed;
        } catch {}
      }
    }
    return { sid, msg };
  };

  const init = await rpc(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "magpie-tools", version: "0.1.0" },
      },
    },
    null,
  );
  if (!init.msg?.result) {
    throw new Error("MCP initialize failed");
  }
  await rpc({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, init.sid).catch(() => {});
  const call = await rpc(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    },
    init.sid,
  );
  if (call.msg?.error) {
    throw new Error(scrubSecrets(call.msg.error.message || "MCP tools/call error", opts.token ? [opts.token] : []));
  }
  if (!call.msg?.result) {
    throw new Error("MCP tools/call returned no result");
  }
  return call.msg.result as McpToolCallResult;
}

export function extractTextContent(result: McpToolCallResult): string {
  return result.content
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text!)
    .join("\n")
    .trim();
}

export interface MagpieTierResult {
  backend: "magpie";
  text: string;
  elapsedMs: number;
  via: "local" | "remote";
}

export async function callMagpieWebSearch(
  toolName: "web_search" | "web_fetch",
  args: Record<string, unknown>,
  cfg: { useLocal: boolean; useRemoteFallback: boolean; timeoutMs: number },
  endpoints: { localUrl: string; remoteBase: string; remoteKey: string },
): Promise<MagpieTierResult> {
  const started = Date.now();
  const errors: string[] = [];

  if (cfg.useLocal) {
    try {
      const result = await callMcpTool(`${endpoints.localUrl}/mcp/magpie/web-search`, toolName, args, {
        timeoutMs: cfg.timeoutMs,
      });
      const text = extractTextContent(result);
      if (!result.isError && text) {
        return { backend: "magpie", text, elapsedMs: Date.now() - started, via: "local" };
      }
      errors.push(`local: ${scrubSecrets(text.slice(0, 150)) || "empty result"}`);
    } catch (err) {
      errors.push(`local: ${scrubSecrets(err instanceof Error ? err.message : String(err)).slice(0, 150)}`);
    }
  }

  if (cfg.useRemoteFallback && endpoints.remoteBase && endpoints.remoteKey) {
    try {
      const result = await callMcpTool(`${endpoints.remoteBase}/mcp/magpie/web-search`, toolName, args, {
        token: endpoints.remoteKey,
        timeoutMs: cfg.timeoutMs,
      });
      const text = extractTextContent(result);
      if (!result.isError && text) {
        return { backend: "magpie", text, elapsedMs: Date.now() - started, via: "remote" };
      }
      errors.push(`remote: ${scrubSecrets(text.slice(0, 150), [endpoints.remoteKey]) || "empty result"}`);
    } catch (err) {
      errors.push(`remote: ${scrubSecrets(err instanceof Error ? err.message : String(err), [endpoints.remoteKey]).slice(0, 150)}`);
    }
  }

  throw new Error(errors.length ? `magpie tier failed (${errors.join("; ")})` : "magpie tier not configured");
}
