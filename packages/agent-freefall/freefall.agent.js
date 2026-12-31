import { readFileSync } from "node:fs"
import { homedir } from "node:os"

// Freefall's Python brain reads this file relative to Path.home(), even
// with XDG_CONFIG_HOME set. Its Swift app can also start its own brain
// with an explicit --provider, which takes precedence over the file.
export const agent = {
  id: "freefall",
  name: "Freefall",
  icon: "https://raw.githubusercontent.com/walidboulanouar/freefall/main/docs/favicon.svg",
  bin: "freefall",
  dir: "~/Library/Application Support/Freefall",
  config: "~/.config/freefall/config.toml",
  model: "provider",
  prefix: "openai-compatible:",
  ua: ["freefall/"],
  notice: "Choose a vision model. Screenshots may go to its provider. Restart freefall serve without --provider before opening the Mac app.",
}

// Freefall allows each planning call 800 output tokens and sends no
// reasoning level of its own: a model that thinks by default can spend all
// of them on that, and Freefall then stops with "all 800 output tokens went
// to the model's reasoning". "none" asks for no thinking; magpie turns it
// into the least a model allows. A level the user set themselves is written
// back as it is.
function ownEffort(path) {
  let text
  try {
    text = readFileSync(path.replace(/^~(?=\/)/, homedir()), "utf8")
  } catch {
    return ""
  }
  const top = text.split(/^\s*\[/m)[0]
  const m = top.match(/^\s*(?:reasoning_effort|"reasoning_effort"|'reasoning_effort')\s*=\s*(["'])(.*?)\1/m)
  return m ? m[2].trim() : ""
}

export function connect({ gateway, agent: at }) {
  // Freefall accepts environment variable names only under [keys].
  // The loopback gateway accepts keyless requests and identifies the
  // agent by path. Freefall appends /chat/completions to this URL.
  return {
    "base_urls.openai-compatible": `${gateway.url.replace(/\/+$/, "")}/agent/freefall/v1`,
    reasoning_effort: ownEffort(at?.config ?? agent.config) || "none",
  }
}
