import assert from "node:assert/strict"
import test from "node:test"
import { expandToolSchema } from "../tool-schema.mjs"
import { sanitizeInputSchema } from "../index.mjs"
import { ensureGeminiArrayItems } from "../array-items.mjs"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const fullPipeline = (schema) => ensureGeminiArrayItems(sanitizeInputSchema(expandToolSchema(schema)))

test("local $ref resolves $defs and definitions with RFC 6901 escapes and preserves sibling overrides", () => {
  const input = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    $defs: {
      "Options/a~b": {
        type: "object",
        description: "Base options",
        default: { path: "." },
        properties: {
          path: { type: "string", pattern: "^[^\\u0000]*$" },
          tags: { type: "array" },
        },
        required: ["path"],
      },
    },
    definitions: { Count: { type: "integer", minimum: 1, default: 2 } },
    properties: {
      options: { $ref: "#/$defs/Options~1a~0b", description: "Search options", default: { path: "/src" } },
      count: { $ref: "#/definitions/Count", maximum: 10, default: 5 },
    },
  }
  const original = structuredClone(input)
  const schema = fullPipeline(input)
  assert.equal(schema.$defs, undefined)
  assert.equal(schema.definitions, undefined)
  assert.equal(schema.$schema, undefined)
  assert.equal(schema.properties.options.type, "object")
  assert.equal(schema.properties.options.properties.path.type, "string")
  assert.equal(schema.properties.options.properties.path.pattern, "^[^\\x{0000}]*$")
  assert.ok(Array.isArray(schema.properties.options.properties.tags.items?.anyOf))
  assert.deepEqual(schema.properties.options.required, ["path"])
  assert.match(schema.properties.options.description, /^Search options \(Base options\)$/)
  assert.deepEqual(schema.properties.options.default, { path: "/src" })
  assert.equal(schema.properties.count.minimum, 1)
  assert.equal(schema.properties.count.maximum, 10)
  assert.equal(schema.properties.count.default, 5)
  assert.deepEqual(input, original)
})

test("allOf combines required fields, intersects bounds and enums, and prunes dangling required keys", () => {
  const schema = fullPipeline({
    allOf: [
      {
        type: "object",
        properties: {
          count: { type: "integer", minimum: 1, maximum: 20 },
          mode: { type: "string", enum: ["read", "write", "admin"] },
        },
        required: ["count"],
      },
      {
        type: "object",
        properties: {
          count: { type: "integer", minimum: 5, maximum: 10 },
          mode: { type: "string", enum: ["write", "admin", "audit"] },
          path: { type: "string" },
        },
        required: ["path", "missing"],
      },
    ],
  })
  assert.equal(schema.allOf, undefined)
  assert.deepEqual(schema.required, ["count", "path"])
  assert.equal(schema.properties.count.minimum, 5)
  assert.equal(schema.properties.count.maximum, 10)
  assert.deepEqual(schema.properties.mode.enum, ["write", "admin"])
})

test("recursive and unresolved $ref terminate with explicit hints", () => {
  const schema = fullPipeline({
    type: "object",
    $defs: {
      Node: { type: "object", properties: { next: { $ref: "#/$defs/Node" } } },
    },
    properties: {
      head: { $ref: "#/$defs/Node" },
      remote: { $ref: "https://example.com/schema.json" },
      missing: { $ref: "#/$defs/Unknown" },
    },
  })
  assert.equal(schema.properties.head.type, "object")
  assert.equal(schema.properties.head.properties.next.type, "object")
  assert.equal(schema.properties.head.properties.next.properties, undefined)
  assert.match(schema.properties.head.properties.next.description, /Recursive schema/)
  assert.equal(schema.properties.remote.type, undefined)
  assert.equal(schema.properties.missing.type, undefined)
  assert.match(schema.properties.remote.description, /Unresolved schema reference/)
  assert.match(schema.properties.missing.description, /Unresolved schema reference/)
})

test("reference expansion is bounded for deep and exponentially shared DAGs", () => {
  const $defs = { End: { type: "string" } }
  for (let i = 0; i < 40; i++) {
    $defs[`Node${i}`] = {
      type: "object",
      properties: {
        a: { $ref: i === 39 ? "#/$defs/End" : `#/$defs/Node${i + 1}` },
        b: { $ref: i === 39 ? "#/$defs/End" : `#/$defs/Node${i + 1}` },
      },
    }
  }
  const schema = fullPipeline({ type: "object", $defs, properties: { root: { $ref: "#/$defs/Node0" } } })
  const text = JSON.stringify(schema)
  assert.match(text, /Schema expansion limit/)
  assert.ok(text.length < 300_000, String(text.length))
  assert.equal(schema.properties.root.type, "object")
  // Cut-off subtrees keep their object type instead of becoming strings.
  assert.doesNotMatch(text, /"type":"string","description":"Schema expansion limit/)
  assert.match(text, /"type":"object","description":"Schema expansion limit/)

  const tripleDefs = { End: { type: "string" } }
  for (let i = 0; i < 40; i++) {
    const next = i === 39 ? "#/$defs/End" : `#/$defs/T${i + 1}`
    tripleDefs[`T${i}`] = { type: "object", properties: { a: { $ref: next }, b: { $ref: next }, c: { $ref: next } } }
  }
  const tripleText = JSON.stringify(fullPipeline({ type: "object", $defs: tripleDefs, properties: { root: { $ref: "#/$defs/T0" } } }))
  assert.match(tripleText, /Schema expansion limit/)
  assert.ok(tripleText.length < 300_000, String(tripleText.length))
})

test("const discriminators, boolean schemas, and additionalProperties booleans vs dictionary schemas are handled cleanly", () => {
  const schema = fullPipeline({
    type: "object",
    additionalProperties: false,
    properties: {
      mode: { const: "read" },
      code: { const: 7 },
      forbidden: false,
      itemsTrue: { type: "array", items: true },
      strictNested: {
        type: "object",
        additionalProperties: false,
        properties: { ok: { type: "boolean" } },
      },
      openDict: {
        type: "object",
        description: "CSS style overrides",
        additionalProperties: true,
      },
      envMap: {
        type: "object",
        description: "Environment variables",
        additionalProperties: { type: "string" },
      },
    },
  })
  assert.equal(schema.additionalProperties, false)
  assert.equal(schema.description, undefined)
  assert.deepEqual(schema.properties.mode, { type: "string", enum: ["read"] })
  assert.equal(schema.properties.code.const, undefined)
  assert.equal(schema.properties.code.type, "integer")
  assert.match(schema.properties.code.description, /Must equal: 7/)
  assert.equal(schema.properties.forbidden.type, undefined)
  assert.match(schema.properties.forbidden.description, /No value is allowed/)
  assert.ok(Array.isArray(schema.properties.itemsTrue.items?.anyOf))
  assert.equal(schema.properties.strictNested.additionalProperties, false)
  assert.equal(schema.properties.openDict.additionalProperties, true)
  assert.match(schema.properties.openDict.description, /Accepts arbitrary additional key-value properties/)
  assert.deepEqual(schema.properties.envMap.additionalProperties, { type: "string" })
  assert.match(schema.properties.envMap.description, /Additional properties: string/)
})

test("root and nested discriminated object unions lift properties, intersect required, and union method enums", () => {
  const cuaLike = fullPipeline({
    type: "object",
    oneOf: [
      {
        type: "object",
        properties: {
          method: { type: "string", const: "screenshot" },
          params: {
            type: "object",
            properties: { displayId: { type: "number" } },
            additionalProperties: false,
          },
        },
        required: ["method"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          method: { type: "string", const: "click" },
          params: {
            anyOf: [
              {
                type: "object",
                properties: { x: { type: "number" }, y: { type: "number" } },
                required: ["x", "y"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: { target: { type: "string" } },
                required: ["target"],
                additionalProperties: false,
              },
            ],
          },
        },
        required: ["method", "params"],
        additionalProperties: false,
      },
    ],
  })

  assert.equal(cuaLike.oneOf, undefined)
  assert.equal(cuaLike.anyOf, undefined)
  assert.equal(cuaLike.type, "object")
  assert.equal(cuaLike.additionalProperties, false)
  assert.deepEqual(cuaLike.required, ["method"])
  assert.deepEqual(cuaLike.properties.method, { type: "string", enum: ["screenshot", "click"] })
  assert.equal(cuaLike.properties.params.type, "object")
  assert.deepEqual(Object.keys(cuaLike.properties.params.properties).sort(), ["displayId", "target", "x", "y"])
  assert.equal(cuaLike.properties.params.required, undefined)
  assert.match(cuaLike.description, /Variants:/)
})

test("nullable Pydantic Optional fields and heterogeneous array item unions stay lossless and idempotent", () => {
  const input = {
    type: "object",
    $defs: {
      Filter: {
        type: "object",
        properties: { tag: { type: "string" } },
        required: ["tag"],
      },
    },
    properties: {
      colorScheme: {
        description: "Preferred theme",
        anyOf: [{ type: "string", enum: ["light", "dark"] }, { type: "null" }],
      },
      plainNullable: {
        anyOf: [{ type: "string" }, { type: "null" }],
      },
      filter: {
        description: "Filter spec",
        anyOf: [{ $ref: "#/$defs/Filter" }, { type: "null" }],
      },
      mode: {
        anyOf: [{ type: "string", const: "auto" }, { type: "string" }],
      },
      order: {
        type: "array",
        items: {
          anyOf: [
            { type: "string" },
            {
              type: "object",
              properties: { type: { const: "divider" } },
              required: ["type"],
            },
          ],
        },
      },
    },
  }
  const once = fullPipeline(input)
  const twice = fullPipeline(once)

  assert.deepEqual(once.properties.colorScheme.type, ["string", "null"])
  assert.equal(once.properties.colorScheme.enum, undefined)
  assert.equal(once.properties.colorScheme.description, 'Preferred theme (Allowed values: "light", "dark", null)')
  assert.deepEqual(
    once.properties.colorScheme,
    fullPipeline({ description: "Preferred theme", type: ["string", "null"], enum: ["light", "dark", null] }),
  )

  assert.deepEqual(once.properties.plainNullable, { type: ["string", "null"] })
  assert.deepEqual(once.properties.plainNullable, fullPipeline({ type: ["string", "null"] }))

  assert.deepEqual(once.properties.filter.type, ["object", "null"])
  assert.deepEqual(once.properties.filter.properties, { tag: { type: "string" } })
  assert.deepEqual(once.properties.filter.required, ["tag"])
  assert.deepEqual(
    once.properties.filter,
    fullPipeline({
      description: "Filter spec",
      type: ["object", "null"],
      properties: { tag: { type: "string" } },
      required: ["tag"],
    }),
  )

  assert.equal(once.properties.mode.type, "string")
  assert.equal(once.properties.mode.enum, undefined)
  assert.match(once.properties.mode.description, /Known values include: "auto"/)

  // Heterogeneous string | object items must NOT be forced to type:"string".
  assert.equal(once.properties.order.items.type, undefined)
  assert.ok(Array.isArray(once.properties.order.items.anyOf))
  assert.deepEqual(once.properties.order.items.anyOf[1].properties.type, { type: "string", enum: ["divider"] })
  assert.match(once.properties.order.items.description, /Accepts anyOf: string \| \{ type: "divider" \}/)
  assert.doesNotMatch(JSON.stringify(once), /gemini/i)
  assert.deepEqual(twice, once)
})

test("a 40-variant union over 4 shared $defs expands fully and lifts to the root", () => {
  const $defs = {}
  for (let d = 0; d < 4; d++) {
    $defs[`D${d}`] = {
      type: "object",
      properties: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`f${d}_${i}`, { type: "string" }])),
    }
  }
  const oneOf = Array.from({ length: 40 }, (_, v) => ({
    type: "object",
    properties: {
      kind: { const: `k${v}` },
      a: { $ref: "#/$defs/D0" },
      b: { $ref: "#/$defs/D1" },
      c: { $ref: "#/$defs/D2" },
      d: { $ref: "#/$defs/D3" },
    },
    required: ["kind"],
  }))
  const schema = fullPipeline({ type: "object", $defs, oneOf })
  const text = JSON.stringify(schema)
  assert.equal(schema.anyOf, undefined)
  assert.equal(schema.oneOf, undefined)
  assert.equal(schema.type, "object")
  assert.deepEqual(schema.required, ["kind"])
  assert.equal(schema.properties.kind.enum.length, 40)
  for (const [key, d] of [["a", 0], ["b", 1], ["c", 2], ["d", 3]]) {
    assert.equal(schema.properties[key].type, "object")
    assert.equal(Object.keys(schema.properties[key].properties).length, 15)
    assert.equal(schema.properties[key].properties[`f${d}_14`].type, "string")
  }
  assert.doesNotMatch(text, /Schema expansion limit|Recursive schema/)
  assert.ok(text.length < 20_000, String(text.length))
})

test("ordinary properties never use the expansion budget", () => {
  const properties = Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`p${i}`, { type: "integer" }]))
  const schema = fullPipeline({ type: "object", properties })
  assert.equal(Object.keys(schema.properties).length, 2100)
  for (const value of Object.values(schema.properties)) assert.deepEqual(value, { type: "integer" })
})

test("shared $ref expansions are separate copies", () => {
  const schema = expandToolSchema({
    type: "object",
    $defs: { P: { type: "object", properties: { x: { type: "number" } } } },
    properties: { a: { $ref: "#/$defs/P" }, b: { $ref: "#/$defs/P" }, c: { $ref: "#/$defs/P" } },
  })
  assert.deepEqual(schema.properties.b, schema.properties.c)
  assert.notEqual(schema.properties.b, schema.properties.c)
  assert.notEqual(schema.properties.b.properties, schema.properties.c.properties)
  schema.properties.b.properties.x.type = "string"
  assert.equal(schema.properties.c.properties.x.type, "number")
})

test("recursive z.lazy trees keep the object type at the cycle and add no string type", () => {
  const schema = fullPipeline({
    type: "object",
    $defs: {
      Node: {
        type: "object",
        properties: {
          name: { type: "string" },
          children: { type: "array", items: { $ref: "#/$defs/Node" } },
        },
        required: ["name"],
      },
    },
    properties: { tree: { $ref: "#/$defs/Node" } },
  })
  const tree = schema.properties.tree
  assert.equal(tree.type, "object")
  assert.deepEqual(tree.required, ["name"])
  assert.equal(tree.properties.children.type, "array")
  assert.equal(tree.properties.children.items.type, "object")
  assert.match(tree.properties.children.items.description, /Recursive schema/)
  assert.doesNotMatch(JSON.stringify(schema), /"type":"string","description":"Recursive/)
})

test("closed prefixItems tuples keep their length and element types", () => {
  const schema = fullPipeline({
    type: "object",
    properties: {
      pair: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }], items: false },
      point: { type: "array", prefixItems: [{ type: "number" }, { type: "number" }], items: false, maxItems: 5 },
      empty: { type: "array", items: false },
    },
  })
  const { pair, point, empty } = schema.properties
  assert.equal(pair.maxItems, 2)
  assert.deepEqual(pair.items.anyOf, [{ type: "string" }, { type: "number" }])
  assert.equal(point.maxItems, 2)
  assert.deepEqual(point.items, { type: "number" })
  assert.equal(empty.maxItems, 0)
  assert.deepEqual(empty.items, { type: "string", description: "No value is allowed by the original schema." })
  assert.equal(empty.description, undefined)
})

test("const literals: numeric and boolean unions keep their values, empty string and null get hints", () => {
  const schema = fullPipeline({
    type: "object",
    properties: {
      version: { anyOf: [{ type: "number", const: 1 }, { type: "number", const: 2 }] },
      flag: { anyOf: [{ const: true }, { const: false }] },
      empty: { const: "" },
      nothing: { const: null },
      seven: { const: 7 },
      ratio: { const: 0.5 },
      on: { const: true },
      shape: { const: { a: 1 } },
      list: { const: [1, 2] },
      nullableConst: { type: ["string", "null"], const: "x" },
      allNull: { anyOf: [{ type: "null" }, { const: null }] },
      maybe: { anyOf: [{ type: "string", enum: ["a", "b"] }, { const: null }] },
    },
  })
  const p = schema.properties
  assert.equal(p.version.type, "number")
  assert.match(p.version.description, /Allowed values: 1, 2/)
  assert.equal(p.flag.type, "boolean")
  assert.match(p.flag.description, /Allowed values: true, false/)
  assert.equal(p.empty.type, "string")
  assert.equal(p.empty.enum, undefined)
  assert.match(p.empty.description, /Must equal: ""/)
  assert.deepEqual(p.nothing, { description: "Must be null." })
  assert.equal(p.seven.type, "integer")
  assert.match(p.seven.description, /Must equal: 7/)
  assert.equal(p.ratio.type, "number")
  assert.equal(p.on.type, "boolean")
  assert.match(p.on.description, /Must equal: true/)
  assert.equal(p.shape.type, "object")
  assert.match(p.shape.description, /Must equal: \{"a":1\}/)
  assert.equal(p.list.type, "array")
  assert.match(p.list.description, /Must equal: \[1,2\]/)
  assert.deepEqual(p.nullableConst, { type: "string", enum: ["x"] })
  assert.deepEqual(p.allNull, { description: "Must be null." })
  assert.deepEqual(p.maybe, { type: ["string", "null"], description: 'Allowed values: "a", "b", null' })
  // Standalone null leaves have no `"type": "null"` or `["null"]`.
  assert.doesNotMatch(JSON.stringify({ nothing: p.nothing, allNull: p.allNull }), /"type"/)
})

test("variant hints keep per-variant descriptions and stay under a length cap", () => {
  const $defs = {}
  for (let d = 0; d < 3; d++) {
    $defs[`S${d}`] = {
      type: "object",
      properties: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`long_field_${d}_${i}`, { type: "string" }])),
    }
  }
  const oneOf = Array.from({ length: 25 }, (_, v) => ({
    type: "object",
    description: `Perform   action ${v}\n with a long description that keeps going well past the snippet limit for sure`,
    properties: {
      action: { const: `act_${v}` },
      x: { $ref: "#/$defs/S0" },
      y: { $ref: "#/$defs/S1" },
      z: { $ref: "#/$defs/S2" },
    },
    required: ["action"],
  }))
  const schema = fullPipeline({ type: "object", $defs, oneOf })
  assert.ok(schema.description.length < 2500, String(schema.description.length))
  assert.match(schema.description, /^Variants: \{ action: "act_0", x\?: object/)
  assert.match(schema.description, /\(Perform action 0 with a long description/)
  assert.match(schema.description, /\| \.\.\. \(\+\d+ more\)$/)
  assert.equal(schema.properties.action.enum.length, 25)

  const two = fullPipeline({
    oneOf: [
      { type: "object", description: "Click at coordinates", properties: { method: { const: "click" } } },
      { type: "object", description: "Take a screenshot", properties: { method: { const: "screenshot" } } },
    ],
  })
  assert.match(two.description, /^Variants: \{ method\?: "click" \} \(Click at coordinates\) \| \{ method\?: "screenshot" \} \(Take a screenshot\)$/)
})

test("true and false property schemas carry hints without a fabricated type", () => {
  const schema = fullPipeline({
    type: "object",
    properties: {
      data: true,
      never: false,
      either: { anyOf: [true, { type: "string" }] },
    },
  })
  assert.deepEqual(schema.properties.data, { description: "Accepts any JSON value." })
  assert.deepEqual(schema.properties.never, { description: "No value is allowed by the original schema." })
  assert.equal(schema.properties.either.type, undefined)
  assert.match(schema.properties.either.description, /Accepts anyOf: any \| string/)
})

test("cross-variant property collisions stay an anyOf with a summary", () => {
  const schema = fullPipeline({
    oneOf: [
      { type: "object", properties: { value: { type: "string" }, ver: { const: 1 } } },
      { type: "object", properties: { value: { type: "number" }, ver: { const: 2 } } },
    ],
  })
  assert.equal(schema.properties.value.type, undefined)
  assert.deepEqual(schema.properties.value.anyOf, [{ type: "string" }, { type: "number" }])
  assert.match(schema.properties.value.description, /Accepts anyOf: string \| number/)
  assert.equal(schema.properties.ver.type, "integer")
  assert.match(schema.properties.ver.description, /Allowed values: 1, 2/)
})

test("$ref to a schema map or a non-schema value is unresolved", () => {
  const schema = fullPipeline({
    type: "object",
    $defs: { E: { type: "string", enum: ["a"] } },
    properties: {
      map: { $ref: "#/properties" },
      defs: { $ref: "#/$defs" },
      enumList: { $ref: "#/$defs/E/enum" },
      named: { $ref: "#/properties/properties" },
      properties: { type: "boolean" },
      real: { $ref: "#/$defs/E" },
    },
  })
  const p = schema.properties
  for (const key of ["map", "defs", "enumList"]) {
    assert.equal(p[key].type, undefined, key)
    assert.equal(p[key].properties, undefined, key)
    assert.match(p[key].description, /Unresolved schema reference/, key)
  }
  assert.deepEqual(p.named, { type: "boolean" })
  assert.deepEqual(p.real, { type: "string", enum: ["a"] })
})

test("allOf narrows number with integer and flags type and enum conflicts", () => {
  const schema = fullPipeline({
    type: "object",
    properties: {
      count: { allOf: [{ type: "number", minimum: 0 }, { type: "integer" }] },
      mixed: { allOf: [{ type: "string" }, { type: "number" }] },
      mode: { allOf: [{ type: "string", enum: ["a"] }, { type: "string", enum: ["b"] }] },
    },
  })
  assert.deepEqual(schema.properties.count, { type: "integer", minimum: 0 })
  assert.equal(schema.properties.mixed.type, "string")
  assert.match(schema.properties.mixed.description, /Conflicting type constraints in allOf: string vs number/)
  assert.equal(schema.properties.mode.enum, undefined)
  assert.match(schema.properties.mode.description, /Conflicting enum constraints in allOf/)
})

test("deep plain schemas without $ref or allOf pass through untouched past depth 64", () => {
  let inner = { type: "integer", minimum: 1 }
  for (let i = 70; i >= 0; i--) {
    inner = { type: "object", properties: { [`l${i}`]: inner } }
  }
  const schema = fullPipeline(inner)
  assert.doesNotMatch(JSON.stringify(schema), /Schema expansion limit/)
  let cur = schema
  for (let i = 0; i <= 70; i++) cur = cur.properties[`l${i}`]
  assert.deepEqual(cur, { type: "integer", minimum: 1 })
})

test("linear $ref and allOf chains stop at depth 64 even when node and byte counts are small", () => {
  const $defs = { N70: { type: "string" } }
  for (let i = 0; i < 70; i++) {
    $defs[`N${i}`] = { type: "object", properties: { next: { $ref: `#/$defs/N${i + 1}` } } }
  }
  const refChain = fullPipeline({ type: "object", $defs, properties: { head: { $ref: "#/$defs/N0" } } })
  const refText = JSON.stringify(refChain)
  assert.match(refText, /Schema expansion limit/)
  assert.ok(refText.length < 20_000, String(refText.length))

  let allOfChain = { type: "object", properties: { leaf: { type: "string" } } }
  for (let i = 0; i < 70; i++) allOfChain = { allOf: [allOfChain] }
  const lowered = fullPipeline(allOfChain)
  assert.match(JSON.stringify(lowered), /Schema expansion limit/)
})

test("inlined byte and node budgets independently cap shared $ref amplification", () => {
  const heavyDefs = {
    Heavy: { type: "object", description: "x".repeat(4000), properties: { ok: { type: "boolean" } } },
  }
  const heavyProps = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`h${i}`, { $ref: "#/$defs/Heavy" }]))
  const heavySchema = fullPipeline({ type: "object", $defs: heavyDefs, properties: heavyProps })
  const heavyText = JSON.stringify(heavySchema)
  assert.match(heavyText, /Schema expansion limit/)
  assert.ok(heavyText.length < 280_000, String(heavyText.length))
  assert.equal(heavySchema.properties.h0.properties.ok.type, "boolean")
  assert.equal(heavySchema.properties.h79.properties, undefined)
  assert.equal(heavySchema.properties.h79.type, "object")

  const tinyDefs = { Tiny: { type: "integer" } }
  const tinyProps = Object.fromEntries(Array.from({ length: 8300 }, (_, i) => [`t${i}`, { $ref: "#/$defs/Tiny" }]))
  const tinySchema = fullPipeline({ type: "object", $defs: tinyDefs, properties: tinyProps })
  assert.deepEqual(tinySchema.properties.t0, { type: "integer" })
  assert.equal(tinySchema.properties.t8299.type, "integer")
  assert.match(tinySchema.properties.t8299.description, /Schema expansion limit/)
})

test("recursive nullable $ref preserves [object, null] at the cycle boundary", () => {
  const schema = fullPipeline({
    type: "object",
    $defs: {
      ListNode: {
        type: ["object", "null"],
        properties: { val: { type: "integer" }, next: { $ref: "#/$defs/ListNode" } },
      },
    },
    properties: { head: { $ref: "#/$defs/ListNode" } },
  })
  assert.deepEqual(schema.properties.head.type, ["object", "null"])
  assert.deepEqual(schema.properties.head.properties.next.type, ["object", "null"])
  assert.match(schema.properties.head.properties.next.description, /Recursive schema/)
})

test("bridge request path delivers expanded schemas to MCP tools/list without inventing a ToolSearch schema", async () => {
  const kit = await createBridgeKit()
  try {
    let listed = null
    kit.prompts.push(async (agent) => {
      listed = await agent.listTools()
      await agent.text("checked tools")
    })

    const res = await kit.request(baseBody({
      tools: [
        { name: "ToolSearch", description: "Custom parameterless tool" },
        {
          name: "cua_action",
          description: "Desktop GUI action",
          input_schema: {
            type: "object",
            $defs: {
              Point: {
                type: "object",
                additionalProperties: false,
                properties: { x: { type: "number" }, y: { type: "number" } },
                required: ["x", "y"],
              },
            },
            oneOf: [
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  method: { const: "move" },
                  params: { $ref: "#/$defs/Point" },
                },
                required: ["method", "params"],
              },
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  method: { const: "capture" },
                  env: { type: "object", additionalProperties: { type: "string" } },
                },
                required: ["method"],
              },
            ],
          },
        },
      ],
    }))
    const parsed = await readSse(res)
    assert.equal(parsed.stopReason, "end_turn")

    const mcpTools = listed?.result?.tools ?? []
    const searchTool = mcpTools.find((t) => t.name === "ToolSearch")
    const cuaTool = mcpTools.find((t) => t.name === "cua_action")

    assert.ok(searchTool, "ToolSearch must be exposed over MCP tools/list")
    assert.deepEqual(searchTool.inputSchema, { type: "object", properties: {}, additionalProperties: true })

    assert.ok(cuaTool, "cua_action must be exposed over MCP tools/list")
    assert.equal(cuaTool.inputSchema.$defs, undefined)
    assert.equal(cuaTool.inputSchema.oneOf, undefined)
    assert.equal(cuaTool.inputSchema.additionalProperties, false)
    assert.deepEqual(cuaTool.inputSchema.required, ["method"])
    assert.deepEqual(cuaTool.inputSchema.properties?.method, { type: "string", enum: ["move", "capture"] })
    assert.deepEqual(cuaTool.inputSchema.properties?.params?.required, ["x", "y"])
    assert.equal(cuaTool.inputSchema.properties?.params?.additionalProperties, false)
    assert.match(cuaTool.inputSchema.properties?.env?.description ?? "", /Additional properties: string/)
  } finally {
    await kit.dispose()
  }
})

// plugins#1140: agy drops whole tools, the largest first, past its 20,000
// customization tokens (ceil(UTF-8 bytes / 3)). Over the bridge, a catalog
// larger than that comes back to agy whole, with shorter descriptions.
test("bridge tools/list keeps every tool of a catalog over agy's budget, within it", async () => {
  const kit = await createBridgeKit()
  try {
    let listed = null
    kit.prompts.push(async (agent) => {
      listed = await agent.listTools()
      await agent.text("checked tools")
    })
    const prose = (n) => "Runs the step it names and says what it did. ".repeat(n) + "Examples: step('a'), step('b')."
    const tools = Array.from({ length: 100 }, (_, i) => ({
      name: `big_tool_${i}`,
      description: prose(8),
      input_schema: {
        type: "object",
        properties: {
          path: { type: "string", description: prose(6) },
          mode: { type: "string", enum: ["fast", "safe"], description: "How." },
        },
        required: ["path"],
      },
    }))
    const tokens = (list) => list.reduce((n, t) => n + Math.ceil(Buffer.byteLength(JSON.stringify(t), "utf8") / 3), 0)
    const res = await kit.request(baseBody({ tools }))
    await readSse(res)
    const mcpTools = listed?.result?.tools ?? []
    assert.deepEqual(mcpTools.map((t) => t.name), tools.map((t) => t.name))
    assert.ok(tokens(tools) > 20000, `the catalog is over agy's budget (${tokens(tools)})`)
    assert.ok(tokens(mcpTools) <= 18000, `what agy is given fits (${tokens(mcpTools)})`)
    for (const t of mcpTools) {
      assert.deepEqual(t.inputSchema.required, ["path"])
      assert.deepEqual(t.inputSchema.properties.mode.enum, ["fast", "safe"])
      assert.equal(t.inputSchema.properties.mode.description, "How.")
      assert.equal(t._meta?.["antigravity/alwaysLoad"], true)
    }
  } finally {
    await kit.dispose()
  }
})

// plugins#1332: agy treats an object with `properties: {}` (or no properties)
// and omitted additionalProperties as closed. JSON Schema allows those keys.
test("plugins#1332 open objects with empty or missing properties allow additional keys", () => {
  const issue = {
    type: "object",
    properties: {
      tool: { type: "string" },
      arguments: {
        type: "object",
        description: "Arguments matching the target tool schema",
        properties: {},
      },
    },
    required: ["tool", "arguments"],
  }
  const expectedIssue = {
    type: "object",
    properties: {
      tool: { type: "string" },
      arguments: {
        type: "object",
        description: "Arguments matching the target tool schema",
        properties: {},
        additionalProperties: true,
      },
    },
    required: ["tool", "arguments"],
  }
  assert.deepEqual(sanitizeInputSchema(issue), expectedIssue)
  assert.deepEqual(fullPipeline(issue), expectedIssue)
  assert.deepEqual(sanitizeInputSchema(sanitizeInputSchema(issue)), expectedIssue)

  const open = (schema) => sanitizeInputSchema(schema)
  assert.deepEqual(open({ type: "object", properties: {} }), {
    type: "object", properties: {}, additionalProperties: true,
  })
  assert.deepEqual(open({ type: "object" }), {
    type: "object", additionalProperties: true,
  })
  assert.deepEqual(open({ properties: {} }), {
    properties: {}, additionalProperties: true,
  })
  assert.deepEqual(open({ type: ["object", "null"], properties: {} }), {
    type: ["object", "null"], properties: {}, additionalProperties: true,
  })
  assert.deepEqual(open({ type: ["object", "null"] }), {
    type: ["object", "null"], additionalProperties: true,
  })
  // An empty patternProperties map is already dropped; it does not keep the object closed.
  assert.deepEqual(open({ type: "object", properties: {}, patternProperties: {} }), {
    type: "object", properties: {}, additionalProperties: true,
  })

  const nested = open({
    type: "object",
    additionalProperties: false,
    properties: {
      bag: { type: "object", properties: {} },
      list: { type: "array", items: { type: "object", properties: {} } },
      tuple: { type: "array", prefixItems: [{ properties: {} }] },
      either: { anyOf: [{ type: "object", properties: {} }, { type: "string" }] },
      one: { oneOf: [{ type: ["object", "null"], properties: {} }, { type: "integer" }] },
      all: { allOf: [{ type: "object", properties: {} }] },
    },
    $defs: { Bag: { type: "object", properties: {} } },
  })
  assert.equal(nested.additionalProperties, false)
  assert.equal(nested.properties.bag.additionalProperties, true)
  assert.equal(nested.properties.list.items.additionalProperties, true)
  assert.equal(nested.properties.tuple.prefixItems[0].additionalProperties, true)
  assert.equal(nested.properties.either.anyOf[0].additionalProperties, true)
  assert.equal(nested.properties.either.anyOf[1].additionalProperties, undefined)
  assert.equal(nested.properties.one.oneOf[0].additionalProperties, true)
  assert.deepEqual(nested.properties.one.oneOf[0].type, ["object", "null"])
  assert.equal(nested.properties.all.allOf[0].additionalProperties, true)
  assert.equal(nested.$defs.Bag.additionalProperties, true)

  const closed = open({
    type: "object",
    properties: {},
    additionalProperties: false,
  })
  assert.equal(closed.additionalProperties, false)
  // unevaluatedProperties: false or a schema constrains extra keys; stamping
  // additionalProperties: true would mark every property evaluated and bypass it.
  const unevalClosed = open({
    type: "object",
    properties: {},
    unevaluatedProperties: false,
  })
  assert.equal(unevalClosed.additionalProperties, undefined)
  assert.equal(unevalClosed.unevaluatedProperties, false)
  assert.deepEqual(
    fullPipeline({ type: "object", unevaluatedProperties: false }),
    { type: "object", unevaluatedProperties: false },
  )
  const unevalSchema = open({
    type: "object",
    unevaluatedProperties: { type: "string" },
  })
  assert.equal(unevalSchema.additionalProperties, undefined)
  assert.deepEqual(unevalSchema.unevaluatedProperties, { type: "string" })
  const unevalOpen = open({
    type: "object",
    properties: {},
    unevaluatedProperties: true,
  })
  assert.equal(unevalOpen.additionalProperties, true)
  assert.equal(unevalOpen.unevaluatedProperties, true)
  const dict = open({
    type: "object",
    properties: {},
    additionalProperties: { type: "string", minLength: 1 },
  })
  assert.deepEqual(dict.additionalProperties, { type: "string", minLength: 1 })
  const nestedDict = open({
    type: "object",
    additionalProperties: { type: "object", properties: {} },
  })
  assert.deepEqual(nestedDict.additionalProperties, {
    type: "object", properties: {}, additionalProperties: true,
  })

  const declared = open({
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
  })
  assert.equal(declared.additionalProperties, undefined)
  assert.deepEqual(declared.required, ["command"])
  const patterned = open({
    type: "object",
    patternProperties: { "^[a-z]+$": { type: "number" } },
  })
  assert.equal(patterned.additionalProperties, undefined)
  assert.deepEqual(patterned.patternProperties, { "^[a-z]+$": { type: "number" } })
  const both = open({
    type: "object",
    properties: { known: { type: "boolean" } },
    patternProperties: { "^x": { type: "object", properties: {} } },
  })
  assert.equal(both.additionalProperties, undefined)
  assert.equal(both.properties.known.additionalProperties, undefined)
  assert.equal(both.patternProperties["^x"].additionalProperties, true)

  // Every pattern key dropped: the object is no longer a pattern map.
  // With no declared properties, the lifted `additionalProperties: false`
  // would still be closed to agy, so the open-object rule applies.
  const dropped = open({
    type: "object",
    properties: {},
    additionalProperties: false,
    patternProperties: { "^(?!x)": { type: "string" } },
  })
  assert.equal(dropped.patternProperties, undefined)
  assert.equal(dropped.additionalProperties, true)
  assert.match(dropped.description, /dropped patternProperties/)
  const droppedWithFields = open({
    type: "object",
    properties: { known: { type: "string" } },
    additionalProperties: false,
    patternProperties: { "^(?!x)": { type: "number" } },
  })
  assert.equal(droppedWithFields.patternProperties, undefined)
  assert.equal(droppedWithFields.additionalProperties, undefined)
  assert.equal(droppedWithFields.properties.known.type, "string")

  assert.deepEqual(open({ type: "string" }), { type: "string" })
  assert.deepEqual(open({ type: "null", properties: {} }), { type: "null" })
  assert.deepEqual(open({ type: ["null"], properties: {} }), { type: ["null"], properties: {} })
  assert.deepEqual(open({ description: "any" }), { description: "any" })
  assert.equal(open(true), true)
  assert.equal(open(false), false)
})

test("uppercase Gemini JSON Schema types normalize to lowercase in scalar and union positions", () => {
  const schema = fullPipeline({
    type: "OBJECT",
    properties: {
      CommandLine: { type: "STRING" },
      WaitMsBeforeAsync: { type: "INTEGER" },
      OptionalTag: { type: ["STRING", "NULL"] },
      Items: { type: "ARRAY", items: { type: "BOOLEAN" } },
      Count: { type: "NUMBER" },
    },
    required: ["CommandLine"],
  })
  assert.equal(schema.type, "object")
  assert.equal(schema.properties.CommandLine.type, "string")
  assert.equal(schema.properties.WaitMsBeforeAsync.type, "integer")
  assert.deepEqual(schema.properties.OptionalTag.type, ["string", "null"])
  assert.equal(schema.properties.Items.type, "array")
  assert.equal(schema.properties.Items.items.type, "boolean")
  assert.equal(schema.properties.Count.type, "number")
})

test("Gemini proto3 stringified numeric bounds coerce to numbers and invalid bounds are dropped", () => {
  const schema = fullPipeline({
    type: "OBJECT",
    minProperties: "1",
    maxProperties: "10",
    properties: {
      steps: {
        type: "ARRAY",
        minItems: "0",
        maxItems: "12",
        items: {
          type: "OBJECT",
          properties: {
            title: { type: "STRING", minLength: "1", maxLength: "80" },
          },
          required: ["title"],
        },
      },
      ratio: {
        type: "NUMBER",
        minimum: "-1.5",
        maximum: "100",
        exclusiveMinimum: true,
        exclusiveMaximum: "99.5",
        multipleOf: "0.5",
      },
      badBounds: {
        type: "STRING",
        minLength: "-2",
        maxLength: "1.5",
        minContains: "abc",
        maxContains: "999999999999999999999999",
        multipleOf: "0",
        minimum: "   ",
        maximum: "0x10",
      },
      mergedAllOf: {
        allOf: [
          { type: "STRING", minLength: "2", maxLength: "20" },
          { type: "STRING", minLength: "5", maxLength: "10" },
        ],
      },
      mergedUnion: {
        anyOf: [
          { type: "string", minLength: "2", maxLength: "8" },
          { type: "string", minLength: "4", maxLength: "12" },
        ],
      },
      uppercaseUnion: {
        anyOf: [
          { type: "STRING", minLength: "2" },
          { type: "NUMBER", minimum: "1.5" },
        ],
      },
      closedTuple: {
        type: "ARRAY",
        prefixItems: [{ type: "STRING" }, { type: "STRING" }, { type: "STRING" }],
        items: false,
        maxItems: "2",
      },
    },
    required: ["steps"],
  })

  assert.strictEqual(schema.minProperties, 1)
  assert.strictEqual(schema.maxProperties, 10)
  assert.strictEqual(schema.properties.steps.minItems, 0)
  assert.strictEqual(schema.properties.steps.maxItems, 12)
  assert.strictEqual(schema.properties.steps.items.properties.title.minLength, 1)
  assert.strictEqual(schema.properties.steps.items.properties.title.maxLength, 80)

  assert.strictEqual(schema.properties.ratio.minimum, -1.5)
  assert.strictEqual(schema.properties.ratio.maximum, 100)
  assert.strictEqual(schema.properties.ratio.exclusiveMinimum, undefined)
  assert.match(schema.properties.ratio.description, /Must be > -1\.5/)
  assert.strictEqual(schema.properties.ratio.exclusiveMaximum, 99.5)
  assert.strictEqual(schema.properties.ratio.multipleOf, 0.5)

  assert.strictEqual(schema.properties.badBounds.minLength, undefined)
  assert.strictEqual(schema.properties.badBounds.maxLength, undefined)
  assert.strictEqual(schema.properties.badBounds.minContains, undefined)
  assert.strictEqual(schema.properties.badBounds.maxContains, undefined)
  assert.strictEqual(schema.properties.badBounds.multipleOf, undefined)
  assert.strictEqual(schema.properties.badBounds.minimum, undefined)
  assert.strictEqual(schema.properties.badBounds.maximum, undefined)

  assert.strictEqual(schema.properties.mergedAllOf.minLength, 5)
  assert.strictEqual(schema.properties.mergedAllOf.maxLength, 10)
  assert.strictEqual(schema.properties.mergedUnion.minLength, 2)
  assert.strictEqual(schema.properties.mergedUnion.maxLength, 12)
  assert.strictEqual(schema.properties.uppercaseUnion.anyOf[0].minLength, 2)
  assert.strictEqual(schema.properties.uppercaseUnion.anyOf[1].minimum, 1.5)
  assert.strictEqual(schema.properties.closedTuple.maxItems, 2)

  // Idempotent on an already-sanitized schema, and fullPipeline is idempotent on normalized schemas.
  assert.deepEqual(sanitizeInputSchema(schema), schema)
  const normalizedSub = fullPipeline({
    type: "object",
    properties: {
      steps: { type: "array", maxItems: "12", items: { type: "string", minLength: "1" } },
      ratio: { type: "number", minimum: "0", exclusiveMinimum: true, multipleOf: "0.5" },
    },
  })
  assert.deepEqual(fullPipeline(normalizedSub), normalizedSub)
})
