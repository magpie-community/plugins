import { describe, expect, test } from "bun:test"
import {
  asBool,
  fallbackModelMap,
  mapModel,
  mapModelList,
  markFallback,
  isFallback,
} from "../lib/models.mjs"
import { FALLBACK_MODELS } from "../lib/config.mjs"

describe("asBool", () => {
  test("treats true, 'true' and 1 alike", () => {
    expect(asBool(true)).toBe(true)
    expect(asBool("true")).toBe(true)
    expect(asBool(" TRUE ")).toBe(true)
    expect(asBool(1)).toBe(true)
    expect(asBool(false)).toBe(false)
    expect(asBool("false")).toBe(false)
    expect(asBool(undefined)).toBe(false)
  })
})

describe("mapModel", () => {
  const raw = {
    id: "glm-5.3-external",
    displayName: "GLM-5.3",
    contextLength: 1_000_000,
    maxOutputTokens: 128_000,
    supportsTools: true,
    supportsImages: false,
    supportsReasoning: true,
    reasoningEfforts: ["max", "high", "low"],
    inputPricePerM: 8,
  }

  test("maps the catalogue entry the way magpie wants it", () => {
    const m = mapModel(raw)
    expect(m.id).toBe("glm-5.3-external")
    expect(m.name).toBe("GLM-5.3")
    expect(m.limit).toEqual({ context: 1_000_000, output: 128_000 })
    expect(m.reasoning).toBe(true)
    expect(m.tool_call).toBe(true)
    expect(m.modalities.input).toEqual(["text"])
    expect(m.variants).toEqual({ max: {}, high: {}, low: {} })
    expect(m.cost.input).toBe(8)
  })

  test("adds images when the model takes them", () => {
    expect(mapModel({ ...raw, supportsImages: true }).modalities.input).toEqual(["text", "image"])
  })

  test("skips 'auto', external entries and nameless rows", () => {
    expect(mapModel({ ...raw, id: "auto" })).toBeNull()
    expect(mapModel({ ...raw, isExternal: true })).toBeNull()
    expect(mapModel({})).toBeNull()
    expect(mapModel(null)).toBeNull()
  })

  test("tolerates missing numbers and odd flags", () => {
    const m = mapModel({ id: "x", supportsTools: "false" })
    expect(m.limit).toEqual({ context: 0, output: 0 })
    expect(m.tool_call).toBe(false)
    expect(m.cost).toBeUndefined()
    expect(m.variants).toBeUndefined()
  })

  test("falls back to the known display name", () => {
    expect(mapModel({ id: "hy4" }, { hy4: "Hy4" }).name).toBe("Hy4")
  })
})

describe("mapModelList", () => {
  test("accepts a bare array and a {data} envelope", () => {
    expect(Object.keys(mapModelList([{ id: "a" }, { id: "auto" }]))).toEqual(["a"])
    expect(Object.keys(mapModelList({ data: [{ id: "b" }] }))).toEqual(["b"])
  })

  test("returns null when the payload is unusable", () => {
    expect(mapModelList({})).toBeNull()
    expect(mapModelList([{ id: "auto" }])).toBeNull()
  })
})

describe("fallback catalogue", () => {
  test("has ids and models magpie can show", () => {
    const map = fallbackModelMap()
    expect(Object.keys(map).length).toBe(Object.keys(FALLBACK_MODELS).length)
    for (const [id, m] of Object.entries(map)) {
      expect(m.id).toBe(id)
      expect(m.name.length).toBeGreaterThan(0)
      expect(m.limit.context).toBeGreaterThan(0)
      expect(m.limit.output).toBeGreaterThan(0)
    }
  })

  test("markFallback sets the symbols magpie reads", () => {
    const list = markFallback({}, "why")
    expect(isFallback(list)).toBe(true)
    expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
    expect(list[Symbol.for("magpie.fellBackWhy")]).toBe("why")
  })
})