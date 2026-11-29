// autopark 的测试：在临时配置目录里造一份 magpie 的状态，然后验证
//   - 余额不足的 key 供应商会被调 admin/provider/off
//   - 纯限流（rate limit）不会被误关
//   - 订阅型供应商默认不会被关
//   - rests 记录消失（余额恢复/签到到账）后，我们关过的会被调 provider/on 重新打开
//   - 本来就手动关掉的供应商，不会被恢复逻辑误开
// 用 MAGPIE_CONFIG_DIR 指向临时目录，fetch 被拦截，不碰真实的 magpie。
//
//   node test.mjs

import { mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const root = join(tmpdir(), "autopark-test-" + Date.now())
mkdirSync(join(root, "magpie"), { recursive: true })
process.env.MAGPIE_CONFIG_DIR = root

const dir = join(root, "magpie")
const write = (name, data) => writeFileSync(join(dir, name), typeof data === "string" ? data : JSON.stringify(data))

write("providers.json", {
  providers: [
    { id: "broke-relay", name: "Broke Relay", key: "sk-x", chat: "https://example.com/v1", models: ["m1"] },
    { id: "sub-provider", name: "Sub Provider", models: ["m2"] },
    { id: "rl-relay", name: "RL Relay", key: "sk-y", chat: "https://example.com/v1", models: ["m3"] },
    { id: "manual-off", name: "Manual Off", key: "sk-z", chat: "https://example.com/v1", models: ["m4"], off: true },
  ],
})
write("caller-keys.json", [{ id: "k1", name: "autopark", secret: "sk-test", admin: "local" }])
write("gateway.json", { addr: "127.0.0.1:3425" })
write("usage.jsonl", "")
write("rests.json", {
  "broke-relay": { why: "credit", status: 402, error: "Sorry, your account balance is insufficient" },
  "rl-relay": { why: "rate_limit", status: 429, error: "rate limit exceeded, retry after 5s" },
  "sub-provider": { why: "credit", status: 402, error: "out of credit" },
  // manual-off 也在 rests 里（比如也欠费），但它本来就是手动关的
  "manual-off": { why: "credit", status: 402, error: "insufficient balance" },
})

// 拦截 fetch：记录每次调用的动作和 provider
const calls = []
globalThis.fetch = async (url, init) => {
  const m = String(url).match(/provider\/(off|on)$/)
  const body = JSON.parse(init.body)
  calls.push({ action: m ? m[1] : "other", id: body.id })
  return new Response(JSON.stringify({ ok: true }), { status: 200 })
}
const offCalls = () => calls.filter((c) => c.action === "off").map((c) => c.id)
const onCalls = () => calls.filter((c) => c.action === "on").map((c) => c.id)

const { onResponse } = await import("./autopark.hooks.mjs")

let pass = true
const check = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + " " + name); if (!cond) pass = false }

// ---- 阶段 1：检测欠费并关闭 ----
await onResponse(null, { options: { dryRun: false } })
await new Promise((r) => setTimeout(r, 2500))

check("阶段1: 余额不足的 key 供应商被关闭", offCalls().includes("broke-relay"))
check("阶段1: 纯限流不被误关", !offCalls().includes("rl-relay"))
check("阶段1: 订阅型默认不关", !offCalls().includes("sub-provider"))
check("阶段1: 本就手动关的不被接管（不重复 off）", !offCalls().includes("manual-off"))
check("阶段1: 只关了该关的", offCalls().length === 1)

const state1 = JSON.parse(readFileSync(join(dir, "autopark-state.json"), "utf8"))
check("阶段1: state 记录了关闭", !!state1.disabled["broke-relay"])
check("阶段1: 手动关的没进 state", !state1.disabled["manual-off"])

// ---- 阶段 2：余额恢复（签到到账 / 窗口重置），rests 记录被 magpie 删掉 ----
// 模拟 magpie：broke-relay 的 rests 没了，providers.json 里它还是 off（我们关的）
write("rests.json", {
  "rl-relay": { why: "rate_limit", status: 429, error: "rate limit exceeded" },
  "manual-off": { why: "credit", status: 402, error: "insufficient balance" }, // 还欠费
})
// broke-relay 仍是 off（我们关的），manual-off 仍是 off（手动的）
write("providers.json", {
  providers: [
    { id: "broke-relay", name: "Broke Relay", key: "sk-x", chat: "https://example.com/v1", models: ["m1"], off: true },
    { id: "sub-provider", name: "Sub Provider", models: ["m2"] },
    { id: "rl-relay", name: "RL Relay", key: "sk-y", chat: "https://example.com/v1", models: ["m3"] },
    { id: "manual-off", name: "Manual Off", key: "sk-z", chat: "https://example.com/v1", models: ["m4"], off: true },
  ],
})

await onResponse(null, { options: { dryRun: false } })
await new Promise((r) => setTimeout(r, 2500))

check("阶段2: 余额恢复的供应商被重新打开", onCalls().includes("broke-relay"))
check("阶段2: 仍欠费的 manual-off 没被误开", !onCalls().includes("manual-off"))
check("阶段2: 恢复后从 state 移除", !JSON.parse(readFileSync(join(dir, "autopark-state.json"), "utf8")).disabled["broke-relay"])

// ---- 阶段 3：恢复后它若再次欠费，应能再次被关（记录已清除，可重新检测）----
write("rests.json", {
  "broke-relay": { why: "credit", status: 402, error: "Sorry, your account balance is insufficient again" },
})
write("providers.json", {
  providers: [
    { id: "broke-relay", name: "Broke Relay", key: "sk-x", chat: "https://example.com/v1", models: ["m1"] },
  ],
})
const before = offCalls().length
await onResponse(null, { options: { dryRun: false } })
await new Promise((r) => setTimeout(r, 2500))
check("阶段3: 恢复后再次欠费能重新关闭", offCalls().length === before + 1)

rmSync(root, { recursive: true, force: true })
process.exit(pass ? 0 : 1)