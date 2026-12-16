// Freefall as a magpie agent.
//
// magpie writes Freefall's own config (~/.config/freefall/config.toml):
// picking a model on the Agents page sets
//
//   provider = "openai-compatible:<provider>/<model>"
//
// plus the [base_urls] / [keys] entries connect() returns, so Freefall's
// planner talks to magpie's local gateway (OpenAI Chat Completions, with
// screenshot images) and every provider / subscription / routing group
// already mapped in magpie becomes usable. Disconnect puts the file back
// as it was.
//
// Freefall never stores a key in config.toml — [keys] only names the
// environment variable the key is read from — so the gateway key is
// handed over through launch.env: while Freefall is on a magpie model,
// magpie puts a `freefall` shell function in place that starts the real
// CLI with OPENAI_COMPATIBLE_API_KEY and the gateway base URL set.
// That covers `freefall run / serve / mcp` from a terminal. The macOS
// app starts its own brain with --provider from its model picker, which
// overrides config.toml; see README.md for that path.

export const agent = {
  id: "freefall",
  name: "Freefall",
  bin: "freefall",
  dir: "~/.config/freefall",
  config: "~/.config/freefall/config.toml",
  // Freefall's planner spec is "vendor:model"; magpie's model id
  // ("provider/model", or a routing group's "group/<name>") is the model.
  model: "provider",
  prefix: "openai-compatible:",
  // Freefall's HTTP client sends User-Agent: freefall/0.1
  ua: ["freefall"],
  // Reasoning effort is asked by the gateway; Freefall sends none itself
  // unless reasoning_effort is set in config.toml.
  effort: true,
  notice:
    "Restart Freefall's brain to pick up the new model: quit and reopen the app, or restart `freefall serve`. Pick a model that can read images — Freefall plans from screenshots. The macOS app's own model picker overrides config.toml, so for the app either run `freefall serve` yourself and let the app connect to it, or see the plugin README.",
  launch: {
    env: {
      OPENAI_COMPATIBLE_API_KEY: "{key}",
      FREEFALL_OPENAI_COMPATIBLE_BASE_URL: "{v1}",
    },
    // No model flag: the model lives in config.toml (provider = ...).
    // Freefall's --provider is a subcommand flag (run/serve), so it
    // cannot be injected before the subcommand.
    model: "",
  },
};

export function connect({ gateway }) {
  return {
    // [base_urls] openai-compatible = "http://127.0.0.1:3425/v1"
    "base_urls.openai-compatible": gateway.v1,
    // [keys] openai-compatible = "OPENAI_COMPATIBLE_API_KEY"
    // (the env var name Freefall reads the key from, never the key)
    "keys.openai-compatible": "OPENAI_COMPATIBLE_API_KEY",
  };
}
