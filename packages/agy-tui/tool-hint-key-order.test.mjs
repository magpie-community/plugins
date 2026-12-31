import { expect, test } from "bun:test"
import { fitOf } from "./index.mjs"
import { mcpToolsOf } from "./tools.mjs"
import { expandToolSchema } from "./tool-schema.mjs"

// plugins#3041: mcpToolsOf writes schema hints into descriptions before
// fitOf hashes the tools, so those hints must not depend on object key order.
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v
const bodyOf = (schema) => ({
  tools: [{ type: "function", function: { name: "f", description: "as the caller wrote it", parameters: { type: "object", properties: { z: { type: "string" }, arg: schema } } } }],
})

function sameAcrossKeyOrders(schema) {
  const body = bodyOf(schema)
  const original = structuredClone(body)
  const a = mcpToolsOf(body)
  const b = mcpToolsOf(sorted(body))
  expect(a[0].inputSchema.properties.arg.description ?? null).toBe(b[0].inputSchema.properties.arg.description ?? null)
  expect(sorted(a)).toEqual(sorted(b))
  expect(fitOf("m", b)).toBe(fitOf("m", a))
  // The caller and agy keep the key order the caller sent.
  expect(body).toEqual(original)
  expect(JSON.stringify(body)).toBe(JSON.stringify(original))
  expect(Object.keys(a[0].inputSchema.properties)).toEqual(["z", "arg"])
  expect(a[0].description).toBe("as the caller wrote it")
  return a[0].inputSchema.properties.arg
}

const obj = {
  type: "object",
  required: ["z", "a"],
  properties: { z: { type: "string" }, a: { type: "number" }, m: { type: "boolean" } },
}
const other = { type: "object", properties: { b: { type: "boolean" } } }

test("object and variant hints list properties in a stable order (#3041)", () => {
  for (const key of ["oneOf", "anyOf"]) {
    const out = sameAcrossKeyOrders({ [key]: [obj, other] })
    expect(out.description).toBe("Variants: { a: number, m?: boolean, z: string } | { b?: boolean }")
    expect(Object.keys(out.properties)).toEqual(["z", "a", "m", "b"])
  }
  const mixed = sameAcrossKeyOrders({ anyOf: [obj, { type: "string" }] })
  expect(mixed.description).toBe("Accepts anyOf: { a: number, m?: boolean, z: string } | string")
  expect(mixed.anyOf[0].required).toEqual(["z", "a"])
  expect(Object.keys(mixed.anyOf[0].properties)).toEqual(["z", "a", "m"])

  const additional = sameAcrossKeyOrders({ type: "object", additionalProperties: obj })
  expect(additional.description).toBe("Additional properties: { a: number, m?: boolean, z: string }")
  expect(Object.keys(additional.additionalProperties.properties)).toEqual(["z", "a", "m"])
})

test("truncated object summaries show the same properties after reordering (#3041)", () => {
  const properties = Object.fromEntries(["z", "y", "x", "w", "v", "u", "t", "b", "a"].map((k) => [k, { type: "string" }]))
  const out = sameAcrossKeyOrders({ type: "object", additionalProperties: { type: "object", properties } })
  expect(out.description).toBe("Additional properties: { a?: string, b?: string, t?: string, u?: string, v?: string, w?: string, x?: string, y?: string, ... }")
  expect(Object.keys(out.additionalProperties.properties)).toEqual(Object.keys(properties))
})

test("pattern property hints are stable and keep retained patterns (#3041)", () => {
  const patternProperties = Object.fromEntries([
    ["^z_", { type: "string" }],
    ["(?=z)", { type: "string" }],
    ["^y_", { type: "number" }],
    ["(?=a)", { type: "number" }],
  ])
  const out = sameAcrossKeyOrders({ type: "object", patternProperties })
  expect(out.description).toContain("Pattern properties: (?=a): number, (?=z): string, ^y_: number, ^z_: string")
  expect(out.description).toContain("dropped patternProperties: (?=a), (?=z)")
  expect(Object.entries(out.patternProperties)).toEqual([["^z_", { type: "string" }], ["^y_", { type: "number" }]])

  const many = Object.fromEntries(["g", "f", "e", "d", "c", "b", "a"].map((k) => ["^" + k, { type: "string" }]))
  const truncated = sameAcrossKeyOrders({ type: "object", patternProperties: many })
  expect(truncated.description).toBe("Pattern properties: ^a: string, ^b: string, ^c: string, ^d: string, ^e: string, ^f: string")
  expect(Object.keys(truncated.patternProperties)).toEqual(Object.keys(many))

  const malformed = sameAcrossKeyOrders({ type: "string", pattern: { z: 1, a: [2, 1] } })
  expect(malformed.description).toBe('pattern: {"a":[2,1],"z":1}')
})

test("enum and const hints sort object keys but keep array and value order (#3041)", () => {
  const values = [{ z: 2, a: [3, 1] }, { y: 0, b: null }, 4]
  const enumerated = sameAcrossKeyOrders({ type: ["object", "number"], enum: values })
  expect(enumerated.description).toContain('Allowed values: {"a":[3,1],"z":2}, {"b":null,"y":0}, 4')

  const constant = sameAcrossKeyOrders({ type: "object", const: values[0] })
  expect(constant.description).toContain('Must equal: {"a":[3,1],"z":2}')

  const union = sameAcrossKeyOrders({ anyOf: [{ enum: [values[0], values[1]] }, { const: { z: 9, a: 8 } }, { type: "string" }] })
  expect(union.description).toBe('Accepts anyOf: {"a":[3,1],"z":2} | {"b":null,"y":0} | {"a":8,"z":9} | string')

  const known = sameAcrossKeyOrders({
    anyOf: [{ type: "string", enum: [{ z: 1, a: 2 }, "x"] }, { type: "string" }],
  })
  expect(known.description).toContain('Known values include: {"a":2,"z":1}, "x"')

  const strings = sameAcrossKeyOrders({ type: "string", enum: ["z", "a", "m"] })
  expect(strings.enum).toEqual(["z", "a", "m"])

  // A different value or a different order inside an array is still a change.
  const fit = (schema) => fitOf("m", mcpToolsOf(bodyOf(schema)))
  const base = fit({ type: "object", enum: [values[0], values[1]] })
  expect(fit(sorted({ type: "object", enum: [values[1], values[0]] }))).not.toBe(base)
  expect(fit({ type: "object", enum: [{ z: 2, a: [1, 3] }, values[1]] })).not.toBe(base)
  expect(fit({ oneOf: [other, obj] })).not.toBe(fit({ oneOf: [obj, other] }))
})

test("array item schemas that differ only in key order are inferred once (#3041)", () => {
  const first = { type: "object", properties: { z: { type: "string" } } }
  const same = { properties: { z: { type: "string" } }, type: "object" }
  const different = { type: "number" }
  const out = sameAcrossKeyOrders({
    type: "array",
    anyOf: [{ type: "array", items: first }, { type: "array", items: same }],
  })
  expect(out.items).toEqual(first)
  expect(Object.keys(out.items)).toEqual(["type", "properties"])

  const distinct = sameAcrossKeyOrders({
    type: "array",
    anyOf: [{ type: "array", items: first }, { type: "array", items: different }, { type: "array", items: same }],
  })
  expect(distinct.items).toEqual({ anyOf: [first, different] })
})

test("special keys in generated hints remain ordinary data (#3041)", () => {
  const value = JSON.parse('{"z":1,"__proto__":{"x":2},"a":null}')
  const out = sameAcrossKeyOrders({ type: "object", const: value })
  expect(out.description).toContain('Must equal: {"__proto__":{"x":2},"a":null,"z":1}')
  const plain = Object.assign(Object.create(null), { z: 1, a: 2 })
  const expanded = expandToolSchema({ type: "object", additionalProperties: { const: plain } })
  expect(expanded.description).toBe('Additional properties: {"a":2,"z":1}')
})
