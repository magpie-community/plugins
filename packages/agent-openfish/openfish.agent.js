// OpenFish (https://github.com/Eas00000n/OpenFish) keeps its provider in
// ~/.openfish/config.json. Its "custom" preset is a generic OpenAI-compatible
// provider, so magpie points provider.id at "custom" and writes the gateway
// baseUrl and key. The main and utility models both follow the picked model,
// and provider.vision follows its image modality when known. OpenFish also
// stores a key per provider and host in provider.keys (keySlot("custom",
// baseUrl)); that slot is written through the merge key so other hosts' keys
// remain. Previous provider fields (headers, activeProfile and
// utilityProfile included) are stashed by magpie and restored on disconnect.
// OpenFish reads config.json at start-up, so restart it after a change.
export const agent = {
  id: "openfish",
  name: "OpenFish",
  icon: "https://raw.githubusercontent.com/Eas00000n/OpenFish/main/design/logo/whale/tile.svg",
  // No global CLI: OpenFish is a desktop app or `npm start` from a checkout,
  // so detection is its config file / data folder.
  dir: "~/.openfish",
  config: "~/.openfish/config.json",
  format: "json",
  model: "provider.model",
  prefix: "",
  merge: ["provider.keys"],
  notice:
    "OpenFish reads ~/.openfish/config.json when it starts: restart OpenFish to use the new model. OpenFish 启动时读取 ~/.openfish/config.json：重启 OpenFish 后生效。",
}

function originOf(raw) {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(\[[^\]]*\]|[^/?#:]+)(?::([0-9]*))?/.exec(String(raw || "").trim())
  if (!m) return ""
  const scheme = m[1].toLowerCase()
  const host = m[2].toLowerCase()
  let port = m[3] || ""
  if (port) {
    const n = Number(port)
    if (((scheme === "http" || scheme === "ws") && n === 80) || ((scheme === "https" || scheme === "wss") && n === 443)) port = ""
    else port = ":" + n
  }
  return scheme + "://" + host + port
}

// OpenFish's keySlot(id, baseUrl) for the custom preset: `id@host[:port]`,
// with the origin lowercased and a default port dropped, as URL.origin has it.
function keySlot(id, baseUrl) {
  const origin = originOf(baseUrl)
  return origin ? id + "@" + origin.replace(/^https?:\/\//, "") : id
}

function modelImages(model) {
  if (!model || typeof model !== "object") return undefined
  if (typeof model.images === "boolean") return model.images
  let list = null
  if (Array.isArray(model.input_modalities)) list = model.input_modalities
  else if (Array.isArray(model.modalities)) list = model.modalities
  else if (model.modalities && typeof model.modalities === "object" && Array.isArray(model.modalities.input)) list = model.modalities.input
  else if (Array.isArray(model.input)) list = model.input
  if (!list) return undefined
  return list.some((item) => typeof item === "string" && item.toLowerCase() === "image")
}

export function connect({ gateway, model } = {}) {
  const v1 = typeof gateway?.v1 === "string" ? gateway.v1.trim() : ""
  const key = typeof gateway?.key === "string" ? gateway.key : ""
  const out = {
    "provider.id": "custom",
    "provider.baseUrl": v1,
    "provider.apiKey": key,
    // A saved active profile or the old provider's headers would otherwise
    // override the custom provider, so clear them while connected. Magpie
    // stashes their previous values and puts them back on disconnect.
    "provider.activeProfile": null,
    "provider.utilityProfile": null,
    "provider.headers": null,
  }
  const modelId = typeof model?.id === "string" ? model.id : ""
  if (modelId) out["provider.utilityModel"] = modelId
  const vision = modelImages(model)
  if (vision !== undefined) out["provider.vision"] = vision
  if (v1 && key) {
    const keys = {}
    keys[keySlot("custom", v1)] = key
    out["provider.keys"] = keys
  }
  return out
}
