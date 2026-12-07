import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { ColabConsoleManager, defaultConsoleDataDir } from "./manager.mjs";

export function loadConsoleBridge(bridgePath = "") {
  const candidates = [
    bridgePath,
    process.env.MAGPIE_COLAB_BRIDGE_PATH,
    path.join(defaultConsoleDataDir(), "bridge.json"),
  ].filter(Boolean);

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (parsed && parsed.url) {
          return { ...parsed, filePath };
        }
      }
    } catch {}
  }
  return null;
}

export async function callConsoleBridge(endpoint, body = {}, { bridgePath = "", timeoutMs = 25_000 } = {}) {
  const bridge = loadConsoleBridge(bridgePath);
  if (!bridge) return null;
  const url = `${String(bridge.url).replace(/\/$/, "")}${endpoint}`;
  const headers = { "Content-Type": "application/json" };
  if (bridge.token) {
    headers["x-console-token"] = bridge.token;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      throw new Error(json?.error || `Console HTTP ${res.status}`);
    }
    return { live: true, data: json };
  } catch (err) {
    // If bridge process is unreachable, let caller fall back cleanly
    if (err?.cause?.code === "ECONNREFUSED" || /fetch failed|ECONNREFUSED|AbortError|timeout/i.test(String(err?.message || ""))) {
      return null;
    }
    throw err;
  }
}

export const CONSOLE_MCP_TOOLS = [
  {
    name: "colab_console_overview",
    description:
      "Get multi-account Colab compute overview across all configured colab-cli accounts (exact CU balances, total CU, burn rates, active runtimes with live RAM/VRAM & idle countdown, keepalive & sniper status).",
    inputSchema: {
      type: "object",
      properties: {
        account: {
          type: "string",
          description: "Specific account ID (e.g. default, research-a, research-b) or 'all' (default).",
        },
        refresh: {
          type: "boolean",
          description: "Fetch live data from Colab APIs (default true).",
        },
      },
    },
  },
  {
    name: "colab_console_specs",
    description: "List eligible Colab GPU/TPU/CPU runtime specs for an account (or 'auto' highest-CU account).",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "Account ID or 'auto' (default)." },
      },
    },
  },
  {
    name: "colab_sniper_start",
    description:
      "Start background GPU sniper queue in the running Colab Console daemon (supports 'auto' highest-CU account selection and 429 exponential backoff).",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "Account ID or 'auto' (default: highest-CU account)." },
        accelerator: { type: "string", description: "Target accelerator: L4, A100, H100, T4, V5E1, CPU." },
        shape: { type: "string", enum: ["STANDARD", "HIGHMEM"], description: "RAM shape (default STANDARD)." },
        interval: { type: "number", description: "Polling interval in seconds (15-300, default 30)." },
      },
      required: ["accelerator"],
    },
  },
  {
    name: "colab_sniper_status",
    description: "Read current GPU sniper queue progress, attempts, last error, and logs.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "colab_sniper_stop",
    description: "Stop the active GPU sniper queue immediately.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "colab_runtime_keepalive",
    description:
      "Toggle 4-minute dual-state WebSocket background keepalive (idle->silent execute, busy->kernel_info) and/or trigger an immediate keepalive ping across active runtimes.",
    inputSchema: {
      type: "object",
      properties: {
        enabled: { type: "boolean", description: "Enable or disable 4-minute background keepalive." },
        trigger: { type: "boolean", description: "Immediately ping active runtimes now." },
        account: { type: "string", description: "Optional account filter." },
      },
    },
  },
  {
    name: "colab_runtime_delete",
    description: "Release/delete an active Colab runtime to stop CU burn immediately.",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "Account ID owning the runtime." },
        name: { type: "string", description: "Runtime resource name (e.g. runtimes/xxx)." },
      },
      required: ["name"],
    },
  },
];

let fallbackManager = null;
function getFallbackManager() {
  if (!fallbackManager) {
    fallbackManager = new ColabConsoleManager({ startTimers: false });
  }
  return fallbackManager;
}

export async function dispatchConsoleTool(name, args = {}, { bridgePath = "" } = {}) {
  switch (name) {
    case "colab_console_overview": {
      const bridged = await callConsoleBridge("/api/overview", args, { bridgePath });
      if (bridged) return bridged.data;
      const mgr = getFallbackManager();
      return args.refresh === false
        ? mgr.getSnapshot()
        : await mgr.refreshOverview({ account: args.account || "all" });
    }
    case "colab_console_specs": {
      const bridged = await callConsoleBridge("/api/specs", args, { bridgePath });
      if (bridged) return bridged.data;
      return await getFallbackManager().getSpecs(args.account || "auto");
    }
    case "colab_runtime_keepalive": {
      const bridged = await callConsoleBridge("/api/keepalive", args, { bridgePath });
      if (bridged) return bridged.data;
      if (args.trigger) {
        return await getFallbackManager().setKeepAlive({
          enabled: args.enabled,
          trigger: true,
          account: args.account || "",
        });
      }
      return {
        ok: false,
        error: "Colab Console daemon is not running; start it with `npm run console` for background 4-min keepalive (or pass trigger: true for a one-shot ping).",
      };
    }
    case "colab_runtime_delete": {
      const bridged = await callConsoleBridge("/api/runtime/delete", args, { bridgePath });
      if (bridged) return bridged.data;
      return await getFallbackManager().deleteRuntime(args);
    }
    case "colab_sniper_start": {
      const bridged = await callConsoleBridge("/api/queue/start", args, { bridgePath });
      if (bridged) return bridged.data;
      return {
        ok: false,
        error: "Colab Console daemon is not running. Start it with `node bin/colab-console.mjs` so the background GPU sniper can persist across tool calls.",
      };
    }
    case "colab_sniper_status": {
      const bridged = await callConsoleBridge("/api/queue/status", {}, { bridgePath });
      if (bridged) return bridged.data;
      return { ok: true, daemon_running: false, queue: { running: false, status_text: "Console daemon offline" } };
    }
    case "colab_sniper_stop": {
      const bridged = await callConsoleBridge("/api/queue/stop", {}, { bridgePath });
      if (bridged) return bridged.data;
      return { ok: true, daemon_running: false, queue: { running: false, status_text: "Console daemon offline" } };
    }
    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

export function startStdioMcpServer() {
  const send = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    const { id, method, params } = msg;
    if (method === "notifications/initialized" || id === undefined) return;

    try {
      if (method === "initialize") {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "magpie-colab-console", version: "0.2.0" },
          },
        });
        return;
      }
      if (method === "tools/list") {
        send({ jsonrpc: "2.0", id, result: { tools: CONSOLE_MCP_TOOLS } });
        return;
      }
      if (method === "tools/call") {
        const result = await dispatchConsoleTool(params?.name, params?.arguments || {});
        send({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: result?.ok === false,
          },
        });
        return;
      }
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    } catch (err) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }],
          isError: true,
        },
      });
    }
  });
}
