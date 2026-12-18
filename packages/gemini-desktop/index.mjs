import { buildTools } from "./lib/tools.mjs"

/**
 * Magpie `kind: "tools"` plugin entry point.
 * Exports ONLY the plugin factory function (required by scripts/check.mjs).
 * Performs zero background network requests, zero agent-config writes,
 * and zero runtime compilation on load.
 */
export async function GeminiDesktopPlugin(input = {}) {
  return {
    tool: buildTools(input),
  }
}

export default GeminiDesktopPlugin
