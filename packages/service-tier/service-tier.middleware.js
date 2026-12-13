// Sub2API's OpenAI Fast/Flex policy (its 系统设置 → 网关服务 → OpenAI
// Fast/Flex 策略) as magpie gateway middleware: one switch for whether the
// service_tier an agent asks for reaches the provider — passed through,
// taken out, turned away, or forced to a tier of your own.
//
//   {"policy": "pass"}            (the default: nothing changed)
//   {"policy": "filter"}          the field never reaches the provider
//   {"policy": "block"}           a request asking a Fast/Flex tier is turned away
//   {"policy": "force_default"}   the same as filter, spelt as a forced tier
//   {"policy": "force_priority"}  Codex's Fast, service_tier "priority"
//   {"policy": "force_flex"}      OpenAI's Flex processing, service_tier "flex"
//   {"policy": "force_ultrafast"} OpenAI's Ultrafast, service_tier "ultrafast"
//
// service_tier is the OpenAI APIs' field, so this acts on Chat and
// Responses requests alone, whatever provider serves them — a force covers
// every provider the gateway serves on those APIs, not only OpenAI's;
// Anthropic's speed and Gemini's options are other things and are left
// alone. magpie's own tier settings (Codex's service tier, a gateway
// key's) are applied before the middleware runs, so the policy has the
// last word on what the client asked for. What it can't reach
// (yetone/magpie#8853): a model's Fast pick and a provider's extra body
// add a tier of magpie's own after the middleware, and a turn on the
// user's own ChatGPT sign-in, on Codex's /backend-api/codex route, runs
// the request hooks and never reaches the middleware at all — so block is
// not a spending cap. The forced speeds cost more or less than the
// standard rate on OpenAI's prices — priority about 2×, ultrafast about
// 6×, flex about half — and flex is the slower lane, refused when
// capacity is short; magpie still takes away a tier an upstream refuses.
//
// "block" turns away a request whose service_tier is one of the Fast/Flex
// tiers — "priority" (and Codex's "fast" word for it), "flex" or
// "ultrafast" — with 403 and a message naming it; "message" in the options
// says your own. A request asking no tier, or a standard one ("default",
// "auto", "scale"), goes on: only what would ask a speed is refused. A
// policy magpie doesn't know is read as pass, so a typo changes nothing.

// Optional model and provider IDs narrow the policy to exact matches.
// A provider-scoped edit runs for each attempt. Block requires model-only
// or global scope because rejection happens before provider selection.

// FORCED is the tier a force policy asks for, "" taking the field out.
const FORCED = { force_default: "", force_priority: "priority", force_flex: "flex", force_ultrafast: "ultrafast" }

// BLOCKED are the tiers a block policy turns away: the Fast/Flex speeds.
const BLOCKED = ["priority", "fast", "flex", "ultrafast"]

export function onRequest(body, ctx) {
  return applyPolicy(body, ctx, false)
}

export function onProvider(body, ctx) {
  return applyPolicy(body, ctx, true)
}

function applyPolicy(body, ctx, providerAttempt) {
  const o = ctx.options
  const policy = typeof (o && o.policy) === "string" ? o.policy.trim().toLowerCase() : ""
  if (!policy || policy === "pass") return
  // service_tier is the OpenAI APIs' field; the other APIs have none
  if (ctx.protocol !== "chat" && ctx.protocol !== "responses") return
  if (!body || typeof body !== "object") return
  const provider = o.provider
  const model = o.model
  if ((provider != null && typeof provider !== "string") || (model != null && typeof model !== "string")) return
  const providerID = (provider || "").trim()
  const modelID = (model || "").trim()
  // Provider selection happens after onRequest. A retry starts with its own body.
  if (providerAttempt !== Boolean(providerID)) return
  if (providerID && (!ctx.provider || ctx.provider.id !== providerID)) return
  if (modelID && ctx.model !== modelID) return
  if (policy === "block") {
    if (providerAttempt) return // only onRequest can reject
    const tier = typeof body.service_tier === "string" ? body.service_tier.trim().toLowerCase() : ""
    if (BLOCKED.includes(tier)) {
      const message = typeof o.message === "string" && o.message ? o.message : `service_tier "${body.service_tier}" is turned away by the service-tier policy`
      ctx.reject(403, message)
    }
    return
  }
  const tier = policy === "filter" ? "" : FORCED[policy]
  if (typeof tier !== "string") return // a policy not known: pass
  if (tier === "") {
    if (!("service_tier" in body)) return
    delete body.service_tier
    return body
  }
  if (body.service_tier === tier) return
  body.service_tier = tier
  return body
}
