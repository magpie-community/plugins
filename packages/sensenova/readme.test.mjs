// README 里写死了几个跟代码一一对应的数字和清单（推理档位、Responses 模型数、
// 实测输出上限、视频输入）。改了 lib/models.mjs 忘了改 README 时这里先炸。
import "./nonet.mjs"
import { readFileSync } from "node:fs"
import { expect, test } from "bun:test"
import { CHAT_MODELS, MEASURED_OUTPUT_LIMITS, RESPONSES_MODEL_IDS } from "./lib/models.mjs"

const raw = readFileSync(new URL("./README.md", import.meta.url), "utf8")
const flat = raw.replace(/\s+/g, " ")

test("README 的推理档位与内置模型清单逐一对应", () => {
  const claimed = Object.fromEntries(
    [...raw.replace(/\s+/g, " ").matchAll(/`([a-z0-9.-]+)` ((?:(?:none|low|medium|high|max)\/)*(?:none|low|medium|high|max))/g)].map(
      (m) => [m[1], m[2]],
    ),
  )
  const coded = Object.fromEntries(CHAT_MODELS.filter((m) => m.efforts?.length).map((m) => [m.id, m.efforts.join("/")]))
  expect(claimed).toEqual(coded)
})

test("README 的 Responses 模型数量与代码集合一致", () => {
  const cn = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]
  const m = raw.replace(/\s+/g, "").match(/Responses协议只列其端点支持的([一二三四五六七八九十]+)个模型/)
  expect(m).not.toBeNull()
  expect(m[1]).toBe(cn[RESPONSES_MODEL_IDS.size])
})

test("README 的实测输出上限与实测表一致", () => {
  for (const [id, { value }] of Object.entries(MEASURED_OUTPUT_LIMITS)) {
    expect(flat, id).toContain(value.toLocaleString("en-US"))
  }
})

test("README 的视频输入声明与模型清单一致", () => {
  const video = CHAT_MODELS.filter((m) => m.inputModalities.includes("video")).map((m) => m.id)
  expect(video).toEqual(["deepseek-flash"])
  expect(flat).toContain("视频输入只有 Chat 协议支持（deepseek-flash）")
})
