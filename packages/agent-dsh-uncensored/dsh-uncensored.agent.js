// Magpie Agent declaration for DeepSeek Harness Uncensored
// (https://github.com/Water-Run/deepseek-harness-uncensored, ~/.dsh-uncensored).
// Runs inside magpie's moejs sandbox; index.mjs + sync.mjs (Bun runtime) sync
// magpie-state.json into ~/.dsh-uncensored/profiles/desktop/cordis.patch.yml,
// .env, and .credentials.yaml, and restore them on disconnect.

const ICON_SVG =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
      '<rect width="64" height="64" rx="14" fill="#0F172A"/>' +
      '<path d="M14 37c0-9.5 7.5-16.5 18-16.5 6.2 0 11.4 2.4 14.5 6.2 2.2-1.8 4.8-2.8 7.5-2.7-1.1 3-1.4 5.8-3 8.1.9 1.6 1.3 3.3 1.3 4.9 0 8.2-7.5 13.5-18.3 13.5-11.4 0-20-5.3-20-13.5zm27.5-3.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6z" fill="#F8FAFC"/>' +
      "</svg>"
  )

export const agent = {
  id: "dsh-uncensored",
  name: "DeepSeek Harness Uncensored",
  aliases: ["dshu", "deepseek-harness-uncensored"],
  dir: "~/.dsh-uncensored",
  config: "~/.dsh-uncensored/magpie-state.json",
  format: "json",
  model: "model",
  icon: ICON_SVG,
  ua: ["deepseek-harness-uncensored", "dsh-uncensored", "dshu"],
  notice: "DeepSeek Harness Uncensored reads its settings when it starts: restart it to use the new model.",
}

export function connect({ gateway, model, models }) {
  return {
    connected: true,
    gatewayUrl: gateway.url,
    gatewayV1: gateway.v1,
    gatewayKey: gateway.key,
    selectedModel: model || null,
    models: Array.isArray(models) ? models : [],
  }
}
