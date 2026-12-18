import { pathsFor, startBridge, sync } from "./sync.mjs"

const instance = Symbol.for("magpie.dsh-uncensored.bridge.v1")

// The agent file runs in moejs, which edits one fixed key-value config file.
// DeepSeek Harness Uncensored stores its patch layer as a top-level YAML array
// (~/.dsh-uncensored/profiles/desktop/cordis.patch.yml) and reads keys from
// .env and .credentials.yaml. This host module mirrors magpie-state.json into
// those files and restores them cleanly on disconnect or plugin exit.
export default async function DshUncensoredBridgePlugin() {
  if (!globalThis[instance]) {
    const paths = pathsFor()
    globalThis[instance] = { stop: startBridge(paths) }
    process.once("exit", () => {
      try {
        sync(paths)
      } catch (err) {
        console.error("[dsh-uncensored] Exit sync error:", err)
      }
    })
  }
  return {}
}
