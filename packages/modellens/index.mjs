// ModelLens as a tool magpie offers every agent (its MCP server
// /mcp/magpie/tools, as modellens_probe). Arguments are JSON Schema,
// so the package needs no zod and no other dependency.
import { DEFAULT_BASE_URL, MAX_MODELS, probe } from "./probe.mjs"

export const ModellensTools = async () => ({
  tool: {
    probe: {
      description:
        "Checks which models a gateway advertises actually answer, before real traffic finds out the hard way. " +
        `Lists ${DEFAULT_BASE_URL}/models (magpie's own gateway by default; pass base_url for any OpenAI-compatible gateway), ` +
        `sends each advertised model one tiny real completion (at most ${MAX_MODELS}, 5 at a time), and classifies it ` +
        "healthy / dead (404/410, delisted upstream) / quota_blocked (429/402) / auth (401/403) / error (incl. timeout), " +
        "with latency. Use it when a routing group keeps failing over, when a model list looks stale, or before trusting " +
        "a gateway's advertised models. For continuous probing, history and evidence-weighted ranking see ModelLens: " +
        "https://github.com/Greatbeing/modellens",
      args: {
        type: "object",
        properties: {
          base_url: {
            type: "string",
            description: `OpenAI-compatible base URL to probe (default ${DEFAULT_BASE_URL}, magpie's own gateway)`,
          },
          models: {
            type: "array",
            items: { type: "string" },
            description: "Model ids to probe; omit to probe everything the gateway advertises",
          },
          timeout_ms: { type: "number", description: "Per-model timeout in milliseconds (default 15000)" },
          api_key_env: {
            type: "string",
            description: "Name of an environment variable holding the API key, if the gateway needs one; the key itself is never returned or logged",
          },
        },
      },
      async execute(args) {
        return probe(args || {})
      },
    },
  },
})
