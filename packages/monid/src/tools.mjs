import { readFileSync } from "node:fs";
import { callMcpTool } from "./mcp.mjs";
import { USER_AGENT } from "./constants.mjs";

const OFFICIAL_TOOLS = JSON.parse(
  readFileSync(new URL("./tools.json", import.meta.url), "utf8"),
);

export const OFFICIAL_TOOL_NAMES = OFFICIAL_TOOLS.map((tool) => tool.name);

const TOOL_TIMEOUT_MS = {
  run: 125_000,
  get_run: 125_000,
  stop_run: 60_000,
  list_runs: 60_000,
};

const DEFAULT_TIMEOUT_MS = 45_000;

function shortToolName(officialName) {
  return officialName.replace(/^monid_/, "");
}

export async function pickedToken(credentials, ctx) {
  if (typeof ctx?.getAuth === "function") {
    const auth = await ctx.getAuth();
    if (auth?.type === "api" && typeof auth.key === "string" && auth.key) return auth.key;
    if (auth?.type === "oauth" && typeof auth.access === "string" && auth.access) {
      return auth.access;
    }
  }
  const auth = await credentials.token(ctx?.abort);
  if (!auth?.token) {
    throw new Error(
      "Not signed in to Monid. Sign in in Magpie, configure apiKey in plugin options, or set MONID_API_KEY.",
    );
  }
  return auth.token;
}

export function buildMonidTools({ credentials, mcpUrl, userAgent = USER_AGENT }) {
  const tools = {};
  for (const def of OFFICIAL_TOOLS) {
    const key = shortToolName(def.name);
    if (!/^[A-Za-z0-9_-]{1,48}$/.test(key)) continue;
    tools[key] = {
      description: def.description,
      args: def.inputSchema ?? { type: "object", properties: {} },
      async execute(args, ctx = {}) {
        const value = args === undefined || args === null ? {} : args;
        if (typeof value !== "object" || Array.isArray(value)) {
          throw new Error("Monid tool arguments must be an object.");
        }
        const token = await pickedToken(credentials, ctx);
        return callMcpTool({
          url: mcpUrl,
          token,
          name: def.name,
          args: value,
          signal: ctx?.abort,
          timeoutMs: TOOL_TIMEOUT_MS[key] ?? DEFAULT_TIMEOUT_MS,
          userAgent,
        });
      },
    };
  }
  return tools;
}
