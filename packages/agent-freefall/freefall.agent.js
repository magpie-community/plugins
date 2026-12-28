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

export function connect({ gateway }) {
  // Freefall accepts environment variable names only under [keys].
  // The loopback gateway accepts keyless requests and identifies the
  // agent by path. Freefall appends /chat/completions to this URL.
  return { "base_urls.openai-compatible": `${gateway.url.replace(/\/+$/, "")}/agent/freefall/v1` }
}
