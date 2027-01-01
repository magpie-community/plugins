import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"

const rawCode = readFileSync(new URL("./page/scene.js", import.meta.url), "utf8")

// Inject a tiny test probe inside the module closure, right before it exports AgentOfficeScene.
function loadShade(source) {
  const scope = {}
  if (!/globalThis\.AgentOfficeScene\s*=/.test(source)) throw new Error("AgentOfficeScene export anchor missing")
  const instrumented = source.replace(/globalThis\.AgentOfficeScene\s*=/, "globalThis.__shadeProbe = { shade: shade, size: () => shadeCache.size };\nglobalThis.AgentOfficeScene =")
  new Function("globalThis", instrumented)(scope)
  return scope.__shadeProbe
}

test("shade cache stays bounded under continuous sinusoidal brightness factors", () => {
  const p = loadShade(rawCode)
  const c = "#3a6ea5"
  const size0 = p.size()
  // 20,000 continuous sine samples (~10,000 distinct float values unquantized)
  for (let i = 0; i < 20000; i++) {
    const out = p.shade(c, 0.1 + 0.08 * Math.sin(i * 0.0123))
    expect(typeof out).toBe("string")
  }
  const sizeAfter = p.size()
  expect(sizeAfter - size0).toBeLessThan(100)
  // Re-running another full period must not grow the cache further once keys settle
  for (let i = 0; i < 20000; i++) p.shade(c, 0.1 + 0.08 * Math.sin(i * 0.0123))
  expect(p.size()).toBe(sizeAfter)
})

test("shade output for exact 0.01 steps is unchanged by quantization", () => {
  const p = loadShade(rawCode)
  for (const step of [-1, -0.25, 0, 0.1, 0.25, 0.5, 1, 1.5]) {
    expect(p.shade("#ffffff", step)).toBe(p.shade("#ffffff", Math.round(step * 100) / 100))
    expect(p.shade("#000000", step)).toBe(p.shade("#000000", Math.round(step * 100) / 100))
  }
})
