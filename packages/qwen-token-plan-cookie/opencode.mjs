// OpenCode 1.x and magpie entry: two independent auth hooks in one package.
// The usage account has no model loader; the API account has no console
// Cookie or fallback token. Keeping those storage scopes separate is part
// of the provider's security boundary.
export { QwenTokenPlanCookiePlugin, QwenTokenPlanAPIPlugin } from "./index.mjs"
