// ModelLens as a tool magpie offers every agent (its MCP server
// /mcp/magpie/tools, as modellens_probe). Arguments are JSON Schema,
// so the package needs no zod and no other dependency.
//
// The tool takes no URL and no key: it only ever probes magpie's own
// local gateway (MAGPIE_ADDR / MAGPIE_KEY from the plugin host), so
// an agent cannot aim it at another host or make it read an
// environment variable of the agent's choosing.
import { MAX_MODELS, probe } from "./probe.mjs"

export const ModellensTools = async () => ({
  tool: {
    probe: {
      description:
        "Checks which models magpie's gateway advertises actually answer, before real traffic finds out the hard way. " +
        "Lists the local gateway's /v1/models, sends each advertised chat model one tiny real completion " +
        `(at most ${MAX_MODELS}, 5 at a time, inside a 50s budget), and classifies it ` +
        "healthy / dead (404/410, delisted upstream) / quota_blocked (429/402) / auth (401/403) / error (incl. timeout), " +
        "with latency. Non-chat models (embedding/image/audio/rerank) and routing groups are skipped unless named in models. " +
        "Use it when a routing group keeps failing over, when the model list looks stale, or before trusting " +
        "the advertised models. For continuous probing, history and evidence-weighted ranking see ModelLens: " +
        "https://github.com/Greatbeing/modellens",
      args: {
        type: "object",
        properties: {
          models: {
            type: "array",
            items: { type: "string" },
            description:
              "Model ids to probe on magpie's gateway (a group/<id> may be named here); omit to probe every advertised chat model",
          },
          timeout_ms: {
            type: "number",
            description: "Per-model timeout in milliseconds (default 10000, at most 20000)",
          },
        },
      },
      async execute(args, ctx) {
        return probe(args || {}, { signal: ctx?.abort })
      },
    },
  },
})
