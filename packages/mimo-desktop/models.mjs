// The domestic MiMo Desktop channel's models: the current desktop presets
// and the free-channel ids third-party proxies use. Every model shares the
// desktop bundle's limits: 1,000,000 context and 128,000 output.
const MODEL = {
  attachment: true,
  tool_call: true,
  reasoning: true,
  limit: { context: 1_000_000, output: 128_000 },
  modalities: { input: ["text", "image"], output: ["text"] },
}

export const MODELS = {
  "mimo-v2.6-pro": { name: "MiMo V2.6 Pro", ...MODEL },
  "mimo-v2.6-flash": { name: "MiMo V2.6 Flash", ...MODEL },
  "mimo-v2.6-pro-ultraspeed": { name: "MiMo V2.6 Pro UltraSpeed", ...MODEL },
  "mimo-x-pro-preview": { name: "MiMo X Pro", ...MODEL },
  "mimo-x-flash-preview": { name: "MiMo X Flash", ...MODEL },
  "mimo-pro": { name: "MiMo Pro", ...MODEL },
  "mimo-flash": { name: "MiMo Flash", ...MODEL },
}
