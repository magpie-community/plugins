// The same policy on Codex's own ChatGPT sign-in, where the middleware
// doesn't run: codex_backend.go relays a bare gpt-* turn on the user's own
// sign-in through the request hooks, not the middleware, and a hook may
// change service_tier (only model, stream and the tools roll back). This
// hook carries pass, filter and the force policies onto those turns.
//
//   {"policy": "pass"}            (the default: nothing changed)
//   {"policy": "filter"}          the field never reaches OpenAI
//   {"policy": "force_default"}   the same as filter, spelt as a forced tier
//   {"policy": "force_priority"}  Codex's Fast, service_tier "priority"
//   {"policy": "force_flex"}      OpenAI's Flex processing; the native lane
//                                 takes it out (codexTierTakenOut), as the
//                                 ChatGPT backend doesn't take flex
//   {"policy": "force_ultrafast"} OpenAI's Ultrafast, service_tier "ultrafast"
//
// "block" is left to the middleware: a hook cannot refuse a request, so a
// turn on the user's own sign-in goes on (README, "Codex's own ChatGPT
// sign-in"). A policy magpie doesn't know is read as pass.
//
// service_tier is the OpenAI APIs' field; Anthropic's speed and Gemini's
// options are other things and are left alone. The hook runs before the
// relay, after magpie's own tier settings (Codex's service tier, a gateway
// key's), so this policy has the last word on what the client asked for.

const FORCED = { force_default: "", force_priority: "priority", force_flex: "flex", force_ultrafast: "ultrafast" }

export async function onRequest(body, ctx) {
  const o = ctx.options
  const policy = typeof (o && o.policy) === "string" ? o.policy.trim().toLowerCase() : ""
  if (!policy || policy === "pass" || policy === "block") return
  if (ctx.protocol !== "chat" && ctx.protocol !== "responses") return
  if (!body || typeof body !== "object") return
  const tier = policy === "filter" ? "" : FORCED[policy]
  if (tier === undefined) return
  if (tier === "") {
    if (!("service_tier" in body)) return
    delete body.service_tier
    return body
  }
  if (body.service_tier === tier) return
  body.service_tier = tier
  return body
}