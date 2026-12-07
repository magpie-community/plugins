import { normalizeOptions } from "./src/config.mjs";
import { ColabCli } from "./src/colab.mjs";
import { AccountRouter } from "./src/router.mjs";
import { dispatchConsoleTool } from "./src/console/mcp-server.mjs";
import { startConsoleServer } from "./src/console/server.mjs";

const PROVIDER = "colab-cli";
let activeConsoleServerPromise = null;

function ensureConsoleServer(port) {
  if (!activeConsoleServerPromise) {
    activeConsoleServerPromise = startConsoleServer({ port, writeBridge: true })
      .then((instance) => {
        instance.manager.refreshOverview().catch(() => {});
        return instance;
      })
      .catch((err) => {
        if (err?.code === "EADDRINUSE") return null;
        activeConsoleServerPromise = null;
        return null;
      });
  }
  return activeConsoleServerPromise;
}

function budget(context = {}) {
  const timeout = AbortSignal.timeout(50_000);
  return context.abort ? AbortSignal.any([context.abort, timeout]) : timeout;
}

export const ColabCliPlugin = async (_input, options) => {
  const config = normalizeOptions(options);
  const router = new AccountRouter(config, new ColabCli(config));
  if (config.autoStartConsole) {
    void ensureConsoleServer(config.consolePort);
  }
  return {
    config: async (settings) => {
      settings.provider ??= {};
      settings.provider[PROVIDER] ??= { name: "Colab CLI Accounts", models: {} };
    },
    auth: {
      provider: PROVIDER,
      maxConcurrency: 1,
      methods: [{
        type: "oauth",
        label: "Register an existing Colab profile (no Google secrets)",
        prompts: [{
          type: "text",
          key: "profileId",
          message: "Configured Colab profile ID",
        }],
        async authorize(inputs) {
          const profile = config.accounts.find((account) => account.id === inputs?.profileId?.trim());
          if (!profile) {
            return { type: "failed", error: "Enter a profile ID from the plugin's accounts options" };
          }
          return {
            url: "",
            method: "auto",
            instructions: "Registers only this profile's name. Authenticate Colab separately in its isolated directory using the configured auth method.",
            async callback() {
              return {
                type: "success", access: "", refresh: "", expires: 0,
                accountId: profile.id, profileId: profile.id,
              };
            },
          };
        },
      }],
      loader: async () => ({
        fetch: async () => Response.json(
          { error: { message: "Colab provides compute tools; call the execute tool", type: "unsupported_operation" } },
          { status: 501 },
        ),
      }),
      async usage(getAuth) {
        const auth = await getAuth();
        const id = auth?.profileId;
        if (!config.accounts.some((account) => account.id === id)) {
          return { error: "Configure and register a Colab profile ID", windows: [], signIn: "kept" };
        }
        return router.usage(id, { signal: budget() });
      },
    },
    tool: {
      status: {
        description: "Inspect configured Colab profiles, compute-unit balances, cooldowns and failover events. Refresh only queries usage; it never creates a runtime.",
        args: {
          type: "object",
          properties: { refresh: { type: "boolean", description: "Poll balances now; active cooldowns remain in force" } },
          additionalProperties: false,
        },
        async execute(args = {}, context) {
          return JSON.stringify(args.refresh
            ? await router.refresh({ force: true, signal: budget(context) })
            : router.snapshot());
        },
      },
      execute: {
        description: "Execute Python on an EXISTING named Colab session. Requires operator option allowExecution. Accounts are isolated; each needs its own session with this name. replaySafe explicitly permits rerunning an idempotent job after an ambiguous remote failure.",
        args: {
          type: "object",
          properties: {
            code: { type: "string", minLength: 1, maxLength: 131072 },
            session: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$" },
            replaySafe: { type: "boolean", default: false },
          },
          required: ["code", "session"],
          additionalProperties: false,
        },
        async execute(args, context) {
          return JSON.stringify(await router.execute(args, { signal: budget(context) }));
        },
      },
      ...(config.enableConsoleTools ? {
        console_overview: {
          description: "Get live multi-account Colab compute overview (exact CU, RAM/VRAM, idle countdown, keepalive & sniper state) via Colab Console.",
          args: {
            type: "object",
            properties: {
              account: { type: "string", description: "Account ID or 'all'" },
              refresh: { type: "boolean", default: true },
            },
            additionalProperties: false,
          },
          async execute(args = {}) {
            return JSON.stringify(await dispatchConsoleTool("colab_console_overview", args, { bridgePath: config.consoleBridgePath }));
          },
        },
        console_specs: {
          description: "List eligible Colab GPU/TPU/CPU runtime specs via Colab Console.",
          args: {
            type: "object",
            properties: { account: { type: "string" } },
            additionalProperties: false,
          },
          async execute(args = {}) {
            return JSON.stringify(await dispatchConsoleTool("colab_console_specs", args, { bridgePath: config.consoleBridgePath }));
          },
        },
        sniper_start: {
          description: "Start background GPU sniper queue in Colab Console (supports 'auto' highest-CU account selection and 429 exponential backoff).",
          args: {
            type: "object",
            properties: {
              account: { type: "string" },
              accelerator: { type: "string" },
              shape: { type: "string", enum: ["STANDARD", "HIGHMEM"] },
              interval: { type: "number" },
            },
            required: ["accelerator"],
            additionalProperties: false,
          },
          async execute(args = {}) {
            return JSON.stringify(await dispatchConsoleTool("colab_sniper_start", args, { bridgePath: config.consoleBridgePath }));
          },
        },
        sniper_status: {
          description: "Inspect Colab Console GPU sniper queue progress and recent logs.",
          args: { type: "object", properties: {}, additionalProperties: false },
          async execute() {
            return JSON.stringify(await dispatchConsoleTool("colab_sniper_status", {}, { bridgePath: config.consoleBridgePath }));
          },
        },
        sniper_stop: {
          description: "Stop the active Colab Console GPU sniper queue.",
          args: { type: "object", properties: {}, additionalProperties: false },
          async execute() {
            return JSON.stringify(await dispatchConsoleTool("colab_sniper_stop", {}, { bridgePath: config.consoleBridgePath }));
          },
        },
        runtime_keepalive: {
          description: "Toggle 4-minute dual-state WebSocket keepalive and/or ping active Colab runtimes immediately.",
          args: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              trigger: { type: "boolean" },
              account: { type: "string" },
            },
            additionalProperties: false,
          },
          async execute(args = {}) {
            return JSON.stringify(await dispatchConsoleTool("colab_runtime_keepalive", args, { bridgePath: config.consoleBridgePath }));
          },
        },
        runtime_delete: {
          description: "Release/delete an active Colab runtime immediately.",
          args: {
            type: "object",
            properties: {
              account: { type: "string" },
              name: { type: "string" },
            },
            required: ["name"],
            additionalProperties: false,
          },
          async execute(args = {}) {
            return JSON.stringify(await dispatchConsoleTool("colab_runtime_delete", args, { bridgePath: config.consoleBridgePath }));
          },
        },
      } : {}),
    },
  };
};
