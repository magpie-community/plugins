import { expect, test } from "bun:test"
import { agyModelOf, effortOf } from "../efforts.mjs"

const LEVELS = [
  { id: "x-1-low", name: "X 1 (Low)" },
  { id: "x-1-medium", name: "X 1 (Medium)" },
  { id: "x-1-high", name: "X 1 (High)" },
]

test("thinking disabled wins over the header and every body level", () => {
  expect(effortOf({ thinking: { type: "disabled" } }, "high")).toBe("")
  expect(effortOf({ thinking: { type: "disabled" }, reasoning_effort: "low" })).toBe("")
  expect(effortOf({ thinking: { type: "disabled" }, output_config: { effort: "max" } })).toBe("")
  expect(agyModelOf("x-1", LEVELS, { thinking: { type: "disabled" } }, "high")).toBe("x-1-high")
  expect(agyModelOf("x-1", LEVELS, { thinking: { type: "disabled" }, reasoning_effort: "low" })).toBe("x-1-high")
  expect(agyModelOf("x-1", LEVELS, { thinking: { type: "disabled" }, output_config: { effort: "max" } })).toBe("x-1-high")
})

test("output_config.effort comes before the Chat fields, and an effective header still wins", () => {
  expect(effortOf({ output_config: { effort: "high" } })).toBe("high")
  expect(effortOf({ output_config: { effort: "HIGH" } })).toBe("high")
  expect(effortOf({ output_config: { effort: "high" } }, "low")).toBe("low")
  expect(effortOf({ reasoning_effort: "low", output_config: { effort: "high" } })).toBe("high")
  expect(effortOf({ reasoning: { effort: "medium" }, output_config: { effort: "high" } })).toBe("high")
  expect(effortOf({ reasoning_effort: "low", output_config: { effort: "bogus" } })).toBe("low")
  expect(effortOf({ output_config: { effort: "high" } }, "bogus")).toBe("high")
  expect(agyModelOf("x-1", LEVELS, { output_config: { effort: "high" } })).toBe("x-1-high")
})

test("thinking enabled leaves the body's level in force", () => {
  expect(effortOf({ thinking: { type: "enabled" }, reasoning_effort: "low" })).toBe("low")
  expect(effortOf({ thinking: { type: "adaptive" }, output_config: { effort: "high" } })).toBe("high")
  expect(agyModelOf("x-1", LEVELS, { thinking: { type: "enabled" }, reasoning_effort: "low" })).toBe("x-1-low")
})

test("the existing Chat fields keep their meaning", () => {
  expect(effortOf({ reasoning_effort: "low" }, "high")).toBe("high")
  expect(effortOf({ reasoning_effort: "LOW" })).toBe("low")
  expect(effortOf({ reasoningEffort: "medium" })).toBe("medium")
  expect(effortOf({ reasoning: { effort: "medium" } })).toBe("medium")
  expect(effortOf({ reasoning_effort: "none" })).toBe("minimal")
  expect(effortOf({ reasoning_effort: "off" })).toBe("minimal")
  expect(effortOf({ reasoning_effort: "ultra" })).toBe("max")
})

test("invalid and empty levels leave the model at its default", () => {
  for (const body of [{}, null, { reasoning_effort: "bogus" }, { output_config: { effort: "bogus" } }, { output_config: { effort: "" } }]) {
    expect(effortOf(body)).toBe("")
    expect(agyModelOf("x-1", LEVELS, body)).toBe("x-1-high")
  }
  expect(effortOf({ thinking: { type: "disabled" }, reasoning_effort: "bogus" })).toBe("minimal")
  expect(effortOf({ thinking: { type: "disabled" } }, "bogus")).toBe("minimal")
  expect(effortOf({ thinking: { type: "disabled" }, output_config: { effort: " " } })).toBe("minimal")
  expect(agyModelOf("x-1", LEVELS, {}, "max")).toBe("x-1-high")
})

test("a model named by its own level is not turned into another level", () => {
  expect(agyModelOf("x-1-low", LEVELS, { reasoning_effort: "high" })).toBe("x-1-low")
  expect(agyModelOf("x-1-low", LEVELS, { thinking: { type: "disabled" } }, "max")).toBe("x-1-low")
  expect(agyModelOf("mystery", LEVELS, { output_config: { effort: "high" } })).toBe("mystery")
})
