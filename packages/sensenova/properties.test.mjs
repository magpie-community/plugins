// 属性测试：不只回放我们修过的具体样例，而是对随机生成的模型行检查不变量，
// 每条都对应一次真实事故（supported_features 消失、403 清空凭据、视频模态
// 串到 Responses、tool_call 与 capabilities.toolcall 打架、未知模型无档位）。
import "./nonet.mjs"
import { expect, test } from "bun:test"
import {
  CHAT_MODELS,
  DEFAULT_EFFORTS,
  IMAGE_MODELS,
  RESPONSES_MODEL_IDS,
  STRAY_MODEL_IDS,
  capabilitiesFor,
  catalogModels,
  filterByPlan,
  modelOf,
  normalizeModel,
  toProviderModel,
} from "./lib/models.mjs"

// mulberry32：固定种子，失败可复现。
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const subset = (r, xs) => xs.filter(() => r() < 0.5)

const ids = [
  ...CHAT_MODELS.map((m) => m.id),
  ...IMAGE_MODELS.map((m) => m.id),
  ...STRAY_MODEL_IDS,
  "unknown-chat-1",
  "fresh-model-x",
]
const modalities = ["text", "image", "video", "audio", "pdf"]

function randomRow(r) {
  const row = {
    id: pick(r, ids),
    input_modalities: subset(r, modalities),
    output_modalities: subset(r, modalities),
    businesses: pick(r, [undefined, [], ["tokenplan"], ["other"], ["tokenplan", "other"]]),
    created: pick(r, [undefined, 0, -1, "1700000000", 1_700_000_000, 1_700_000_000_000, 1e18, NaN, Infinity]),
  }
  if (r() < 0.3) row.supported_features = pick(r, [["reasoning"], ["tools"], ["reasoning", "tools"], [], "reasoning", [123]])
  if (r() < 0.3) row.reasoning = r() < 0.5
  if (r() < 0.3) row.supports_tools = r() < 0.5
  if (r() < 0.3) row.name = "raw-name"
  if (r() < 0.3) row.efforts = subset(r, [...DEFAULT_EFFORTS])
  return row
}

test("normalizeModel 对任意随机行不抛错且守住能力/档位不变量", () => {
  const r = rng(0x5e45e)
  for (let i = 0; i < 400; i++) {
    const raw = randomRow(r)
    const normalized = normalizeModel(raw)
    if (!raw || typeof raw.id !== "string") continue
    expect(normalized).not.toBeNull()
    expect(normalized.id).toBe(raw.id)
    if (normalized.reasoning) {
      expect(normalized.efforts.length).toBeGreaterThan(0)
      const curated = CHAT_MODELS.find((m) => m.id === raw.id)
      if (curated) expect(normalized.efforts).toEqual(curated.efforts)
      else expect(normalized.efforts).toEqual(DEFAULT_EFFORTS)
    } else {
      expect(normalized.efforts).toEqual([])
    }
    expect(normalized.released === "" || /^\d{4}-\d{2}-\d{2}$/.test(normalized.released)).toBe(true)
    if (raw.supported_features === undefined && !CHAT_MODELS.some((m) => m.id === raw.id) && !IMAGE_MODELS.some((m) => m.id === raw.id)) {
      // 活接口不再给 supported_features：未知新模型必须拿到默认能力，而不是空档位；
      // 纯图片输出的除外，它走图片接口，不带推理与工具
      const drawsOnly = (raw.output_modalities ?? []).length > 0 && !(raw.output_modalities ?? []).includes("text")
      if (raw.reasoning === undefined && raw.supports_tools === undefined) {
        expect(normalized.reasoning).toBe(!drawsOnly)
        expect(normalized.supportsTools).toBe(true)
        expect(normalized.efforts).toEqual(drawsOnly ? [] : DEFAULT_EFFORTS)
      }
    }
  }
})

test("capabilitiesFor：文档清单、supported_features 与默认值三条路都对", () => {
  const r = rng(0xcafe)
  for (const m of CHAT_MODELS) {
    const caps = capabilitiesFor(m.id)
    expect(caps.efforts).toEqual(m.efforts)
    expect(caps.reasoning).toBe(m.reasoning === true)
    expect(caps.tools).toBe(m.supportsTools === true)
  }
  for (const m of IMAGE_MODELS) {
    expect(capabilitiesFor(m.id)).toEqual({ reasoning: false, tools: false, efforts: [], inputModalities: m.inputModalities })
  }
  for (let i = 0; i < 100; i++) {
    const id = "brand-new-" + i
    const feats = pick(r, [[], ["reasoning"], ["tools"], ["reasoning", "tools"]])
    const caps = capabilitiesFor(id, feats)
    if (!feats.length) {
      // 连 supported_features 都没有：最稳的默认是“能推理、能工具、四档”
      expect(caps).toEqual({ reasoning: true, tools: true, efforts: DEFAULT_EFFORTS, inputModalities: [] })
      continue
    }
    expect(caps.reasoning).toBe(feats.includes("reasoning"))
    expect(caps.tools).toBe(feats.includes("tools"))
    expect(caps.efforts).toEqual(feats.includes("reasoning") ? DEFAULT_EFFORTS : [])
    expect(caps.inputModalities).toEqual([])
  }
})

test("catalogModels：凭据业务、杂项 id、Responses 白名单与图像过滤对任意组合成立", () => {
  const r = rng(0x403)
  for (let i = 0; i < 400; i++) {
    const row = randomRow(r)
    const normalized = normalizeModel(row)
    if (!normalized) continue
    for (const protocol of [undefined, "chat", "responses", "anthropic"]) {
      for (const images of [true, false]) {
        const listed = catalogModels([normalized], { images, protocol })
        const hit = listed.some((m) => m.id === normalized.id)
        const stray = STRAY_MODEL_IDS.includes(normalized.id)
        const biz = Array.isArray(row.businesses) && row.businesses.length > 0 && !row.businesses.includes("tokenplan")
        const outputs = normalized.outputModalities
        const chat = outputs.includes("text")
        const image = outputs.includes("image") && !chat
        const allowed = chat || (images && image)
        const responses = protocol !== "responses" || RESPONSES_MODEL_IDS.has(normalized.id)
        expect(hit, `${normalized.id} ${protocol} ${images}`).toBe(!stray && !biz && allowed && responses)
      }
    }
  }
})

test("filterByPlan：空计划集合返回空表，而不是放行全部", () => {
  const r = rng(0xb0b)
  for (let i = 0; i < 50; i++) {
    const rows = Array.from({ length: 5 }, (_, j) => normalizeModel({ id: `m-${i}-${j}` }))
    expect(filterByPlan(rows, new Set())).toEqual([])
    const covered = new Set(rows.filter(() => r() < 0.5).map((m) => m.id))
    expect(filterByPlan(rows, covered).map((m) => m.id).sort()).toEqual([...covered].sort())
  }
})

test("modelOf：tool_call 与 capabilities.toolcall 一致，视频只随 Chat 且可由 video:false 关闭", () => {
  const r = rng(0x51de)
  for (let i = 0; i < 300; i++) {
    const row = randomRow(r)
    const reasoning = r() < 0.5 ? undefined : r() < 0.5
    const supportsTools = r() < 0.5 ? undefined : r() < 0.5
    const m = modelOf({ ...row, reasoning, supportsTools })
    expect(m.tool_call).toBe(m.capabilities.toolcall)
    expect(m.capabilities.input.image).toBe(m.modalities.input.includes("image"))
    expect(m.capabilities.input.video ?? false).toBe(m.modalities.input.includes("video"))
    expect(m.reasoning).toBe(m.capabilities.reasoning)
    if (m.reasoning) {
      expect(Object.keys(m.variants ?? {}).length).toBeGreaterThan(0)
    } else {
      expect(m.variants).toBeUndefined()
    }
    const off = modelOf({ ...row, reasoning, supportsTools, video: false })
    expect(off.modalities.input).not.toContain("video")
    expect(off.capabilities.input.video).toBeUndefined()
  }
})

test("toProviderModel：Responses 只暴露 none 档，Anthropic 不含 minimal/xhigh，未知模型 default 档", () => {
  for (const protocol of ["chat", "anthropic", "responses"]) {
    for (const m of CHAT_MODELS) {
      const out = toProviderModel(m, "sensenova-token-plan", { protocol })
      const levels = Object.keys(out.variants)
      if (protocol === "responses") expect(levels.every((x) => x === "none" || !m.efforts.includes("none"))).toBe(true)
      if (protocol === "anthropic") expect(levels.some((x) => x === "minimal" || x === "xhigh")).toBe(false)
      for (const level of levels) expect(m.efforts).toContain(level)
    }
  }
  const fresh = toProviderModel(normalizeModel({ id: "brand-new", input_modalities: ["text"] }), "p", { protocol: "chat" })
  expect(Object.keys(fresh.variants)).toEqual(DEFAULT_EFFORTS)
})

test("未知纯图片模型不带推理与工具（!draws 门控）", () => {
  const row = normalizeModel({ id: "brand-new-draw", input_modalities: ["text"], output_modalities: ["image"] })
  expect(row).toBeTruthy()
  expect(row.reasoning).toBe(false)
  expect(row.efforts).toEqual([])
  const m = modelOf({ id: row.id, output_modalities: ["image"] })
  expect(m.reasoning).toBe(false)
  expect(m.capabilities.reasoning).toBe(false)
  expect(m.variants).toBeUndefined()
  expect(m.tool_call).toBe(false)
  expect(m.capabilities.toolcall).toBe(false)
})
