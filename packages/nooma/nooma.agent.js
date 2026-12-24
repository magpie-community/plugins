// Nooma (https://nooma.now) reads magpie's address, key and allowed models from
// ~/.nooma/magpie-agent.json, after Nooma has created ~/.nooma on first launch.
// See https://nooma.now/magpie.html for schema, fs.watch reload, loopback & /api/hello verification.
//
// No `model` key: magpie shows a switch and a model filter on Nooma's row,
// and every Nooma assistant picks its own chat and sub-agent model from the
// models listed here. Switching it off puts the file back, and Nooma goes
// back to its own models.
export const agent = {
  id: "nooma",
  name: "Nooma",
  icon: "data:image/png;base64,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",
  dir: "~/.nooma",
  config: "~/.nooma/magpie-agent.json",
  format: "json",
  ua: ["nooma"],
};

export function connect({ gateway, models }) {
  const gatewayUrl = gateway && gateway.url ? String(gateway.url).trim() : "";
  const v1Url =
    gateway && gateway.v1
      ? String(gateway.v1).trim()
      : gatewayUrl
        ? gatewayUrl.replace(/\/+$/, "") + "/v1"
        : "";
  const apiKey = gateway && gateway.key ? String(gateway.key).trim() : "";
  if (!gatewayUrl) throw new Error("Nooma requires gateway.url from magpie.");
  if (!apiKey) throw new Error("Nooma requires gateway.key from magpie.");

  return {
    enabled: true,
    gatewayUrl,
    v1Url,
    apiKey,
    models: Array.isArray(models)
      ? models
          .map((m) => ({
            id: String(m.id || ""),
            name: String(m.name || m.id || ""),
            context: Number(m.context || 0),
            output: Number(m.output || 0),
            images: Boolean(m.images),
            ...(m.video ? { video: true } : {}),
            ...(m.audio ? { audio: true } : {}),
            efforts: Array.isArray(m.efforts) ? m.efforts.map(String) : [],
          }))
          .filter((m) => m.id)
      : [],
  };
}
