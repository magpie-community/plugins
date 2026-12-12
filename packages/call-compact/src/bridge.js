// A request-only handoff between Magpie's Bun hook and Go/JS middleware.
// The middleware removes this field before routing to a provider.
export const BRIDGE = "__magpie_call_compact_v1";
