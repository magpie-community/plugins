// call.mjs — one prompt through the plugin's loader, prints the reply text.
//
//   $env:HTTPS_PROXY="http://127.0.0.1:20808"; $env:NODE_USE_ENV_PROXY="1"
//   node tools/call.mjs <userId> [model] [prompt]
import plugin from "../provider.mjs"

const userId = process.argv[2]
const model = process.argv[3] || "deepseek-flash"
const prompt = process.argv[4] || "用一句话说明你现在能正常回答。"

const srv = await plugin.server({}, {})
const loader = await srv.auth.loader(async () => ({ type: "api", key: "ignored", accountId: userId }))

const res = await loader.fetch(`${loader.baseURL}/messages`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model,
    max_tokens: 128,
    messages: [{ role: "user", content: prompt }],
  }),
})

const text = await res.text()
console.log("status", res.status)
if (process.argv.includes("--raw")) console.log(text)
try {
  const j = JSON.parse(text)
  const parts = (j.content ?? []).map((p) => p.text ?? `[${p.type}]`)
  console.log("model", j.model, "stop", j.stop_reason, "usage", JSON.stringify(j.usage ?? {}))
  console.log("reply:", parts.join(""))
} catch {
  console.log(text.slice(0, 500))
}
