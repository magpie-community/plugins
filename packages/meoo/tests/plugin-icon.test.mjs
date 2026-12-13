// tests/plugin-icon.test.mjs —— 两份图标必须一致（HOOKS：provider 行与插件卡片各读一份）

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { MeooAuthPlugin } from "../index.mjs"

test("auth.icon 与 package.json 的 magpie.icon 是同一份 Meoo 图标", async () => {
  const plugin = await MeooAuthPlugin({ client: {} })
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

  assert.ok(plugin.auth.icon.startsWith("data:image/png;base64,"), "auth.icon 应是 PNG data URI，不是模板占位符")
  assert.equal(plugin.auth.icon, pkg.magpie.icon, "两份图标必须逐字节一致")
})