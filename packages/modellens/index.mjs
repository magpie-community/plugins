// Tools magpie offers every agent (its MCP server
// /mcp/magpie/tools, as modellens_probe and modellens_status). Arguments
// are JSON Schema, so the package needs no zod and no other dependency.
//
// The tool deliberately accepts no base_url and no credential: it
// only ever probes magpie's own gateway (MAGPIE_ADDR / MAGPIE_KEY
// from the plugin host), so it cannot be aimed at another endpoint
// or made to exfiltrate an environment secret.
//
// It also sends nothing by default. Probing spends the user's plan
// quota and looks, upstream, like filler traffic, so it runs only
// when the user has opted in through the plugin's options
// ({"allow_probing": true}) and only for the few models the caller
// names explicitly — there is no "probe everything advertised".
import { MAX_MODELS, probe } from "./probe.mjs"
import { MAX_STATUS_MODELS, readStatus } from "./status.mjs"

export const ModellensTools = async (_input, options) => ({
  tool: {
    probe: {
      description:
        "Checks whether a few named models actually answer through magpie's gateway, by sending each one " +
        "tiny real completion, one at a time, and classifying it healthy / dead (404/410) / " +
        "quota_blocked (429/402) / auth (401/403) / error (incl. timeout), with latency. " +
        `Name at most ${MAX_MODELS} models explicitly; there is no probe-everything mode. ` +
        "Each probe spends a little of the user's plan quota, so the tool sends nothing unless the user " +
        "has turned on this plugin's allow_probing option in magpie. Use it when the user asks whether " +
        "specific models are alive, not to survey the whole gateway.",
      args: {
        type: "object",
        additionalProperties: false,
        required: ["models"],
        properties: {
          models: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: MAX_MODELS,
            description: `The model ids to check, named explicitly (1 to ${MAX_MODELS})`,
          },
          timeout_ms: { type: "number", description: "Per-model timeout in milliseconds (default and maximum 15000)" },
        },
      },
      async execute(args, ctx) {
        return probe(args || {}, {
          signal: ctx?.abort,
          allowProbing: options?.allow_probing === true,
        })
      },
    },
    status: {
      description:
        "Read the cached model-health status written by ModelLens's monitor on this computer: " +
        "the gateway summary and, when given, named models with state (alive/down/unknown), failure class, " +
        "evidence (probe or real usage), last success and next due time. Zero network calls and zero tokens. " +
        "This is the monitor's last recorded state, not a live check: check updated_at and age_s, and call " +
        "modellens_probe when a fresh answer is needed. Works even when probing is off.",
      args: {
        type: "object",
        additionalProperties: false,
        properties: {
          models: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_STATUS_MODELS,
            description: `Optional model ids to look up (up to ${MAX_STATUS_MODELS}); omit for the gateway summary`,
          },
        },
      },
      async execute(args) {
        return readStatus(args || {}, { options })
      },
    },
  },
})
