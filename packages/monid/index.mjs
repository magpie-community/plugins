import { join } from "node:path";
import { Credentials } from "./src/auth.mjs";
import { callMcpTool } from "./src/mcp.mjs";
import { startOAuth } from "./src/oauth.mjs";
import { buildMonidTools, pickedToken } from "./src/tools.mjs";
import {
  DEFAULT_MCP_URL,
  PROVIDER,
  USER_AGENT,
  serviceURL,
} from "./src/constants.mjs";

function mcpEndpoint(options) {
  const url = serviceURL(options?.mcpUrl ?? DEFAULT_MCP_URL, "Monid MCP");
  if (url.search || url.hash) throw new Error("Monid MCP URL must not have a query or hash.");
  return url.href;
}

function money(value) {
  if (value === 0) return "$0.00";
  const digits = value < 0.01 ? 4 : 2;
  return `$${value.toFixed(digits)}`;
}

function balancePayload(result) {
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent;
  }
  const text = Array.isArray(result?.content)
    ? result.content.find((part) => part?.type === "text" && typeof part.text === "string")?.text
    : undefined;
  if (!text) throw new Error("Monid returned no balance.");
  return JSON.parse(text);
}

async function readUsage(credentials, mcpUrl, getAuth, options) {
  const signal = options?.signal;
  const token = await pickedToken(credentials, { getAuth, abort: signal });
  try {
    const result = await callMcpTool({
      url: mcpUrl,
      token,
      name: "monid_balance",
      args: {},
      signal,
      timeoutMs: 20_000,
      userAgent: USER_AGENT,
    });
    const data = balancePayload(result);
    const value = data?.balance?.value;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { plan: "Monid", windows: [], error: "Monid returned no balance." };
    }
    const currency =
      typeof data?.balance?.currency === "string" ? data.balance.currency : "USD";
    const held =
      typeof data?.held?.value === "number" && Number.isFinite(data.held.value)
        ? Math.max(0, data.held.value)
        : 0;
    const balance = Math.max(0, value);
    const windows = [
      {
        name: "Wallet",
        balance,
        unit: currency,
        balanceText: money(balance),
      },
    ];
    if (held > 0) {
      windows.push({
        name: "Held",
        amount: held,
        unit: currency,
        aside: true,
        display: money(held),
      });
    }
    return { plan: "Monid", windows };
  } catch (error) {
    const status = error?.status;
    if (status === 401 || status === 403) {
      return {
        plan: "Monid",
        windows: [],
        error: "Monid refused the sign-in or API key.",
        signIn: "expired",
      };
    }
    return {
      plan: "Monid",
      windows: [],
      error: error instanceof Error ? error.message : "Unable to read Monid balance.",
    };
  }
}

export const MonidTools = async (input, options = {}) => {
  const opts = options && typeof options === "object" ? options : {};
  if (opts.apiKey !== undefined && typeof opts.apiKey !== "string") {
    throw new Error("apiKey must be a string.");
  }
  const mcpUrl = mcpEndpoint(opts);
  const oauthBase = new URL(mcpUrl).origin;
  const credentials = new Credentials(input, opts);
  const tools = buildMonidTools({ credentials, mcpUrl, userAgent: USER_AGENT });

  return {
    config: async (config) => {
      config.provider ??= {};
      config.provider[PROVIDER] ??= { name: "Monid", models: {} };
    },
    auth: {
      provider: PROVIDER,
      single: true,
      methods: [
        {
          type: "oauth",
          label: "Sign in to Monid",
          authorize: () =>
            startOAuth(
              oauthBase,
              undefined,
              input?.directory
                ? join(input.directory, "monid-oauth-client.json")
                : undefined,
            ),
        },
        { type: "api", label: "Monid API key", placeholder: "monid_live_…" },
      ],
      refreshLead: 60_000,
      refresh: (auth) => credentials.renew(auth),
      usage: (getAuth, _provider, usageOptions) =>
        readUsage(credentials, mcpUrl, getAuth, usageOptions),
    },
    tool: tools,
  };
};
