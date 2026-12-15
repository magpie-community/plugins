// index.js — a magpie plugin that keeps UOS AI's model list in step with
// magpie, the way magpie keeps any agent's config in step.
//
// Two parts, both magpie's own contracts:
//
//   agent.js        package.json "magpie.agent": UOS AI as a row in magpie's
//                   Agents page, with magpie's models in its picker. magpie
//                   writes the gateway, key and picked model into a bridge
//                   file, and takes them out on Disconnect.
//   this file       the load function magpie calls in its plugin host (Bun).
//                   It starts the watcher that turns that file into UOS AI's
//                   own model list (lib/bridge.js).
//
// UOS AI has no config file to write, so the bridge file is the seam: magpie
// writes it as it would any agent's config, and the watcher writes UOS AI's
// SQLite list when it changes. Neither UOS AI nor magpie is patched.

import { startBridge } from "./bridge.mjs"

let bridge = null

/**
 * Called by magpie when it loads the plugin, which is when magpie starts.
 * Answers the empty hook set (this plugin adds no provider of its own: UOS AI
 * is the agent here, and magpie's models are already its own).
 */
export const UosAi = async () => {
  if (!bridge) {
    try {
      bridge = startBridge()
    } catch (e) {
      process.stdout.write(`[uosai] bridge didn't start: ${e?.message ?? e}\n`)
    }
  }
  return {}
}

export default UosAi
