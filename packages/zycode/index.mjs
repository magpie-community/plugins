import { pathsFor, startBridge, sync } from "./bridge.mjs"

const instance = Symbol.for("magpie.zycode.bridge.v1")

// The agent file runs in moejs, which edits json, yaml and env but not
// TOML, and writes one fixed file. This part runs in magpie's plugin host:
// it finds the home zycode uses (~/.zycode, ~/.pi-python, $ZYCODE_HOME or
// $PI_HOME), puts what magpie wrote into the [model] table of its
// agent.toml and the key line of its local.env, and takes it out again.
export default async function ZycodeBridgePlugin() {
  if (!globalThis[instance]) {
    const paths = pathsFor()
    globalThis[instance] = { stop: startBridge(paths) }
    // magpie takes its lines out of its file before it closes the host on
    // disable or removal: undo zycode's files on the way out, without
    // waiting for the next poll.
    process.once("exit", () => {
      try { sync(paths) } catch (e) { console.error(`zycode bridge paused, zycode's files left as they are${e.refusal ? `: ${e.message}` : ""}`) }
    })
  }
  return {}
}
