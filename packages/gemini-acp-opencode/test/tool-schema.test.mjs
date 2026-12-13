import { test } from "node:test"
import assert from "node:assert/strict"
import { ensureGeminiArrayItems, PERMISSIVE_ARRAY_DEPTH, PERMISSIVE_LEAF_TYPES, expandToolSchema, normalizeToolCatalog, sanitizeInputSchema, toolChoiceDirective } from "../lib/tool-schema.mjs"
import { isRE2Safe, sanitizePatternFields, sanitizePatternString, translateUnicodeEscapes } from "../lib/re2-pattern.mjs"

test("normalizes RE2 escapes and removes patterns Gemini rejects", () => {
  assert.equal(translateUnicodeEscapes(String.raw`\uD83D\uDE00`), String.raw`\x{1F600}`)
  for (const pattern of ["(?=x)", "(?<=x)", String.raw`(a)\1`, String.raw`\S`, String.raw`\z`, String.raw`\Qx\E`, "(a{100}){20}"]) {
    assert.equal(isRE2Safe(pattern), false, pattern)
    const sanitized = sanitizeInputSchema({ type: "string", pattern }, false)
    assert.equal(sanitized.pattern, undefined)
    assert.match(sanitized.description, /pattern:/)
  }
  const object = sanitizeInputSchema({ properties: { nested: { type: "string", pattern: "(?=n)" } }, patternProperties: { "(?=x)": { type: "string" } }, additionalProperties: false })
  assert.equal(object.additionalProperties, undefined)
  assert.equal(object.patternProperties, undefined)
  assert.equal(object.properties.nested.pattern, undefined)
})

test("expands local references and intersections within a bounded budget", () => {
  const defs = { item: { allOf: [{ type: "object", properties: { name: { type: "string" } } }, { required: ["name"], additionalProperties: false }] } }
  const root = { $defs: defs, properties: { inner: { $ref: "#/$defs/item" } } }
  const expanded = expandToolSchema(root)
  assert.deepEqual(expanded.properties.inner.required, ["name"])
  assert.equal(expanded.properties.inner.additionalProperties, false)
  assert.equal(expanded.$defs, undefined)
  assert.match(JSON.stringify(expandToolSchema({ $ref: "#" })), /Recursive schema/)
  defs.large = { description: "x".repeat(270000), type: "string" }
  root.properties.large = { $ref: "#/$defs/large" }
  assert.ok(JSON.stringify(expandToolSchema(root)).length < 270000)
})

test("preserves safe schema constraints and gives untyped arrays permissive items", () => {
  const clean = sanitizeInputSchema({
    properties: {
      nullable: { type: ["null", "string", "null"], properties: { stale: {} }, items: { type: "string" } },
      union: { type: ["number", "string"] },
      enumerated: { enum: ["a", "", 3] },
      literal: { const: 4 },
      tuple: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }], items: false },
      choice: { oneOf: [{ type: "string" }, { type: "null" }] },
      dictionary: { additionalProperties: { type: "string" } },
    },
  })
  assert.deepEqual(clean.properties.nullable, { type: ["string", "null"] })
  assert.deepEqual(clean.properties.union, { anyOf: [{ type: "number" }, { type: "string" }] })
  assert.deepEqual(clean.properties.enumerated.enum, ["a"])
  assert.match(clean.properties.enumerated.description, /Allowed values/)
  assert.match(clean.properties.literal.description, /Must equal: 4/)
  assert.equal(clean.properties.tuple.maxItems, 2)
  assert.deepEqual(clean.properties.choice.type, ["string", "null"])
  assert.deepEqual(clean.properties.dictionary.additionalProperties, { type: "string" })
  assert.ok(ensureGeminiArrayItems({ type: "array" }).items.anyOf.length > 1)
  assert.deepEqual(sanitizeInputSchema(null), { type: "object", properties: {} })
})

test("filters declared tools and emits directives for required selections", () => {
  const tools = [{ name: "Read" }, { name: "Grep" }]
  assert.deepEqual(normalizeToolCatalog(tools, "none"), [])
  assert.deepEqual(normalizeToolCatalog(tools, { type: "none" }), [])
  const choice = { type: "tool", name: "Read" }
  const catalog = normalizeToolCatalog(tools, choice)
  assert.deepEqual(catalog.map((tool) => tool.name), ["Read"])
  assert.match(toolChoiceDirective(choice, catalog), /MUST call the "Read" tool/)
  assert.match(toolChoiceDirective({ type: "any" }, catalog), /MUST call one/)
  assert.equal(toolChoiceDirective({ type: "any" }, []), "")
  assert.throws(() => normalizeToolCatalog(tools, { type: "tool", name: "Other" }), {
    statusCode: 400, code: "invalid_tool_choice", noRetry: true,
  })
})

function check(name, ok, detail) {
  assert.ok(ok, detail ? name + " — " + detail : name)
}

function sanitize(schema) {
  return ensureGeminiArrayItems(schema)
}

function permissiveTypes(items) {
  return (items?.anyOf || []).map((branch) => branch.type)
}

function isPermissiveItems(items, depth = PERMISSIVE_ARRAY_DEPTH) {
  const types = permissiveTypes(items)
  if (JSON.stringify(types) !== JSON.stringify([...PERMISSIVE_LEAF_TYPES, "array"])) return false
  const arrayBranch = items.anyOf[types.indexOf("array")]
  if (depth <= 1) {
    return JSON.stringify((arrayBranch.items?.anyOf || []).map((branch) => branch.type)) === JSON.stringify(PERMISSIVE_LEAF_TYPES)
  }
  return isPermissiveItems(arrayBranch.items, depth - 1)
}

function countArrayDepth(items) {
  let depth = 0
  let node = items
  while (node?.anyOf) {
    const arrayBranch = node.anyOf.find((branch) => branch && branch.type === "array")
    if (!arrayBranch) break
    depth++
    node = arrayBranch.items
  }
  return depth
}


const fullPipeline = (schema) => sanitizeInputSchema(schema, schema.type === "object" || !schema.type)

test("regression checks for RE2 grouping, classes, repeats, escapes, and pattern properties", () => {
  const NUL_CLASS = "^[^\\u0000]*$"
  const NUL_CLASS_RE2 = "^[^\\x{0000}]*$"
  const PATH_LOOKAHEAD = "^/(?!/)(?:[^\\u0000-\\u0020\\u007f\\\\#%]|%[0-9a-fA-F]{2})*(?![\\s\\S])"

  check("translate \\u0000 in a character class",
    translateUnicodeEscapes(NUL_CLASS) === NUL_CLASS_RE2,
    translateUnicodeEscapes(NUL_CLASS))

  check("translate \\u{0000} and \\u007f",
    translateUnicodeEscapes("\\u{0000}\\u007f") === "\\x{0000}\\x{007f}",
    translateUnicodeEscapes("\\u{0000}\\u007f"))

  check("translate is idempotent on \\x{0000}",
    translateUnicodeEscapes(NUL_CLASS_RE2) === NUL_CLASS_RE2)

  check("does not translate a literal backslash-u sequence",
    translateUnicodeEscapes("\\\\u0000") === "\\\\u0000")

  check("translated NUL class is RE2-safe", isRE2Safe(NUL_CLASS_RE2))
  check("untranslated \\u0000 is not RE2-safe", !isRE2Safe(NUL_CLASS))
  check("lookahead path pattern is not RE2-safe even after translation",
    !isRE2Safe(translateUnicodeEscapes(PATH_LOOKAHEAD)))

  check("plain ^[a-z]+$ is RE2-safe", isRE2Safe("^[a-z]+$"))
  check("non-capturing group and digits are RE2-safe", isRE2Safe("(?:foo){1,3}"))
  check("\\p{L} is RE2-safe", isRE2Safe("\\p{L}+"))
  check("named group (?P<name>) is RE2-safe", isRE2Safe("(?P<name>[a-z]+)"))
  check("JS named group (?<name>) is RE2-safe", isRE2Safe("(?<name>[a-z]+)"))
  check("flags group is RE2-safe", isRE2Safe("(?i)abc"))
  check("possessive *+ is not RE2-safe", !isRE2Safe("a*+"))
  check("lookahead is not RE2-safe", !isRE2Safe("(?=a)"))
  check("lookbehind is not RE2-safe", !isRE2Safe("(?<=a)"))
  check("backreference is not RE2-safe", !isRE2Safe("(a)\\1"))
  check("unclosed class is not RE2-safe", !isRE2Safe("[a-z"))
  check("trailing backslash is not RE2-safe", !isRE2Safe("abc\\"))

  // Repeat bounds: RE2 rejects a count over 1000, min > max, and nested or leading repeats.
  check("repeat count 1000 is RE2-safe", isRE2Safe("^.{0,1000}$"))
  check("repeat count over 1000 is not RE2-safe", !isRE2Safe("^.{0,2000}$"))
  check("repeat count 1001 is not RE2-safe", !isRE2Safe("a{1001}"))
  check("open repeat with min over 1000 is not RE2-safe", !isRE2Safe("a{1001,}"))
  check("min greater than max is not RE2-safe", !isRE2Safe("a{3,2}"))
  check("nested repeats are not RE2-safe", !isRE2Safe("a{2}{3}"))
  check("leading bare {2} is not RE2-safe", !isRE2Safe("{2}"))
  check("a well-formed {2} after an atom is RE2-safe", isRE2Safe("a{2}"))
  check("grouped repeat product (a{1000}){2} is not RE2-safe", !isRE2Safe("(a{1000}){2}"))
  check("grouped repeat product (a{500}){3} is not RE2-safe", !isRE2Safe("(a{500}){3}"))
  check("grouped repeat product (a{32}){32} is not RE2-safe", !isRE2Safe("(a{32}){32}"))
  check("grouped repeat product (a{3}){333} is RE2-safe", isRE2Safe("(a{3}){333}"))
  check("grouped repeat product (a{3}){334} is not RE2-safe", !isRE2Safe("(a{3}){334}"))
  check("(a{1000}){1} does not trip the product limit", isRE2Safe("(a{1000}){1}"))
  check("(a{1000})+ is RE2-safe (star/plus are not product-checked)", isRE2Safe("(a{1000})+"))
  check("concat siblings are not multiplied: (a{10}b{10}){100}", isRE2Safe("(a{10}b{10}){100}"))
  check("concat siblings product (a{10}b{10}){101} is not RE2-safe", !isRE2Safe("(a{10}b{10}){101}"))
  check("alternation takes the heavier branch: (a{10}|b{20}){50}", isRE2Safe("(a{10}|b{20}){50}"))
  check("alternation product (a{10}|b{20}){51} is not RE2-safe", !isRE2Safe("(a{10}|b{20}){51}"))
  check("inverted class range [z-a] is not RE2-safe", !isRE2Safe("[z-a]"))
  check("ordinary class range [a-z] is RE2-safe", isRE2Safe("[a-z]"))
  check("[a-] trailing hyphen is RE2-safe", isRE2Safe("[a-]"))
  check("[a--] inverted range is not RE2-safe", !isRE2Safe("[a--]"))
  check("inverted hex range is not RE2-safe", !isRE2Safe("[\\x{5A}-\\x{41}]"))
  check("hex class range is RE2-safe", isRE2Safe("[\\x{41}-\\x{5A}]"))

  // `[:` inside a class is a POSIX named class in Go's regexp, but literal
  // characters in JS. Drop every such pattern, including ones Go can compile.
  check("[^é[:alpha:] is not RE2-safe (POSIX class, missing closing ])", !isRE2Safe("[^é[:alpha:]"))
  check("[*?\\-[:alpha:] is not RE2-safe (POSIX class, missing closing ])", !isRE2Safe("[*?\\-[:alpha:]"))
  check("[[:alpha:]a-\\d is not RE2-safe (POSIX class, invalid escape)", !isRE2Safe("[[:alpha:]a-\\d"))
  check("[[:alpha:]] is not RE2-safe (would compile in Go but match differently)", !isRE2Safe("[[:alpha:]]"))
  check("[a-z] without a POSIX class stays RE2-safe", isRE2Safe("[a-z]"))
  {
    const dropped = sanitizePatternString("[^é[:alpha:]")
    check("sanitizePatternString drops a POSIX class inside a bracket",
      !dropped.ok && dropped.pattern === undefined, JSON.stringify(dropped))
  }

  // Escapes RE2 does not take, inside or outside a class.
  check("[\\b] is not RE2-safe", !isRE2Safe("[\\b]"))
  check("[\\Qa] is not RE2-safe", !isRE2Safe("[\\Qa]"))
  check("\\é is not RE2-safe", !isRE2Safe("\\é"))
  check("\\b outside a class is RE2-safe", isRE2Safe("\\bword"))
  check("\\Q...\\E is dropped (RE2 quoting, not ECMA-262)", !isRE2Safe("\\Qabc\\E"))
  check("\\a is dropped (BEL in RE2, literal a in JS)", !isRE2Safe("\\a"))
  check("\\A is dropped (start-of-text in RE2, literal A in JS)", !isRE2Safe("\\A"))

  // \\p names Go does not know, including the ECMA Script= form.
  check("\\p{Greek} is RE2-safe", isRE2Safe("\\p{Greek}"))
  check("\\p{Script=Greek} is not RE2-safe", !isRE2Safe("\\p{Script=Greek}"))
  check("unknown \\p name is not RE2-safe", !isRE2Safe("\\p{NotARealScript}"))
  check("\\p{^L} negation is RE2-safe", isRE2Safe("\\p{^L}"))

  // Out-of-range code points.
  check("\\x{10FFFF} is RE2-safe", isRE2Safe("\\x{10FFFF}"))
  check("\\u{110000} is not RE2-safe after translation",
    !isRE2Safe(translateUnicodeEscapes("\\u{110000}")))
  check("translated \\x{110000} is not RE2-safe", !isRE2Safe("\\x{110000}"))

  // Surrogate pairs must be joined into one code point.
  {
    const joined = translateUnicodeEscapes("\\uD83D\\uDE00")
    check("escaped surrogate pair joins into one code point",
      joined === "\\x{1F600}", joined)
    const literal = translateUnicodeEscapes("😀")
    check("literal emoji joins into one code point",
      literal === "\\x{1F600}", literal)
    check("joined emoji escape is RE2-safe", isRE2Safe(joined))
    check("joining is idempotent on \\x{1F600}",
      translateUnicodeEscapes("\\x{1F600}") === "\\x{1F600}")
    check("mixed escaped-high + raw-low surrogates join",
      translateUnicodeEscapes("\\uD83D" + String.fromCharCode(0xDE00)) === "\\x{1F600}")
    check("mixed raw-high + escaped-low surrogates join",
      translateUnicodeEscapes(String.fromCharCode(0xD83D) + "\\uDE00") === "\\x{1F600}")
  }

  // \\z and \\S compile in RE2 but differ from JS; drop them into a hint.
  check("\\z is not treated as RE2-safe (JS vs RE2 semantics)", !isRE2Safe("\\z"))
  check("\\S is not treated as RE2-safe (JS vs RE2 semantics)", !isRE2Safe("\\S"))
  check("\\s stays RE2-safe", isRE2Safe("\\s+"))
  {
    const droppedZ = sanitizePatternString("end\\z")
    check("sanitizePatternString drops \\z into a failed result",
      !droppedZ.ok && droppedZ.pattern === undefined, JSON.stringify(droppedZ))
    const droppedS = sanitizePatternString("\\S+")
    check("sanitizePatternString drops \\S into a failed result",
      !droppedS.ok, JSON.stringify(droppedS))
  }

  {
    const kept = sanitizePatternString(NUL_CLASS)
    check("sanitizePatternString keeps translated NUL class",
      kept.ok && kept.pattern === NUL_CLASS_RE2, JSON.stringify(kept))
    const dropped = sanitizePatternString(PATH_LOOKAHEAD)
    check("sanitizePatternString drops lookahead path pattern",
      !dropped.ok && dropped.pattern === undefined, JSON.stringify(dropped))
    const named = sanitizePatternString("(?<name>[a-z]+)")
    check("sanitizePatternString keeps (?<name>…)",
      named.ok && named.pattern === "(?<name>[a-z]+)", JSON.stringify(named))
  }

  {
    const node = { type: "string", description: "a path", pattern: PATH_LOOKAHEAD }
    sanitizePatternFields(node)
    check("sanitizePatternFields drops invalid pattern and hints with the original",
      node.pattern === undefined && typeof node.description === "string"
        && node.description.includes("pattern: ")
        && node.description.includes("(?!/)")
        && !node.description.includes("pattern: pattern:"),
      JSON.stringify(node))
  }

  {
    const node = { type: "string", pattern: NUL_CLASS }
    sanitizePatternFields(node)
    check("sanitizePatternFields rewrites a translatable pattern in place",
      node.pattern === NUL_CLASS_RE2 && node.description === undefined,
      JSON.stringify(node))
    sanitizePatternFields(node)
    check("sanitizePatternFields is idempotent after a rewrite",
      node.pattern === NUL_CLASS_RE2 && node.description === undefined,
      JSON.stringify(node))
  }

  {
    const node = {
      type: "object",
      patternProperties: {
        [NUL_CLASS]: { type: "string" },
        [PATH_LOOKAHEAD]: { type: "number" },
      },
    }
    sanitizePatternFields(node)
    check("patternProperties: translatable key is rewritten, invalid key is dropped",
      Object.keys(node.patternProperties).length === 1
        && Object.hasOwn(node.patternProperties, NUL_CLASS_RE2)
        && (node.description || "").includes("dropped patternProperties"),
      JSON.stringify(node))
  }

  {
    const node = {
      type: "object",
      additionalProperties: false,
      patternProperties: {
        "^(?!x)": { type: "string" },
      },
    }
    sanitizePatternFields(node)
    check("dropping every patternProperties key does not leave additionalProperties:false (reject-all)",
      node.patternProperties === undefined
        && node.additionalProperties !== false
        && (node.description || "").includes("dropped patternProperties")
        && (node.description || "").includes("additionalProperties:false was lifted"),
      JSON.stringify(node))
  }
})

test("regression checks for preserving typed, tuple, nullable, and composed array items", () => {
  // Production shape: Pydantic Optional[list[str]] as seen on minimax-code input_images.
  {
    const production = sanitize({
      type: "object",
      properties: {
        input_images: {
          anyOf: [
            { items: { type: "string" }, type: "array" },
            { type: "null" },
          ],
          default: null,
          title: "Input Images",
          type: "array",
        },
      },
    })
    const images = production.properties.input_images
    check("Pydantic optional array (production input_images) gets typed items from anyOf",
      images.type === "array"
        && images.items && images.items.type === "string"
        && Array.isArray(images.anyOf)
        && images.anyOf.some((branch) => branch && branch.type === "null"),
      JSON.stringify(images))
    check("production input_images sanitizer is idempotent",
      JSON.stringify(sanitize(production)) === JSON.stringify(production))
  }

  // Do not narrow a string|list union by stamping type: array on the parent.
  {
    const schema = sanitize({
      type: "object",
      properties: {
        path: {
          anyOf: [
            { type: "string" },
            { type: "array", items: { type: "string" } },
          ],
        },
        list_or_string: {
          anyOf: [
            { type: "array", items: { type: "string" } },
            { type: "string" },
          ],
        },
      },
    })
    const path = schema.properties.path
    const flipped = schema.properties.list_or_string
    check("string|list union keeps both branches and does not get type:array",
      path.type === undefined
        && Array.isArray(path.anyOf)
        && path.anyOf[0].type === "string"
        && path.anyOf[1].type === "array"
        && path.anyOf[1].items.type === "string",
      JSON.stringify(path))
    check("list|string union (array first) is also left un-narrowed",
      flipped.type === undefined
        && flipped.anyOf[0].type === "array"
        && flipped.anyOf[1].type === "string",
      JSON.stringify(flipped))
  }

  // Do not drop null from an array|null anyOf that has no top-level type.
  {
    const schema = sanitize({
      type: "object",
      properties: {
        maybe: {
          anyOf: [
            { type: "array", items: { type: "string" } },
            { type: "null" },
          ],
          default: null,
        },
      },
    })
    const maybe = schema.properties.maybe
    check("array|null anyOf without a top-level type keeps null and is not forced to type:array",
      maybe.type === undefined
        && maybe.anyOf.some((branch) => branch && branch.type === "null")
        && maybe.anyOf.some((branch) => branch && branch.type === "array"),
      JSON.stringify(maybe))
  }

  // Bare array / items:true get a least-narrowing typed items + a hint, not string.
  {
    const schema = sanitize({
      type: "object",
      properties: {
        bare: { type: "array" },
        items_true: { type: "array", items: true },
        empty_items: { type: "array", items: {} },
        desc_only: { type: "array", items: { description: "paths" } },
        from_enum: { type: "array", items: { enum: ["a", "b"] } },
        from_props: { type: "array", items: { properties: { url: { type: "string" } } } },
        tuple: { type: "array", items: [{ type: "string" }, { type: "number" }] },
        prefix: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }] },
        nullable: { type: ["array", "null"] },
        nested: {
          type: "array",
          items: {
            type: "object",
            properties: {
              tags: { type: "array" },
            },
          },
        },
        contains_arr: { type: "object", contains: { type: "array" } },
      },
    })
    const p = schema.properties
    check("bare array gets permissive typed items and a hint, not string",
      isPermissiveItems(p.bare.items)
        && (p.bare.description || "").includes("array items were untyped"),
      JSON.stringify(p.bare))
    check("permissive items allow several levels of nested arrays, not just one",
      // Literal 8: reading PERMISSIVE_ARRAY_DEPTH here would stay green if it were 1.
      countArrayDepth(p.bare.items) === 8,
      String(countArrayDepth(p.bare.items)))
    check("items:true gets permissive typed items and a hint",
      isPermissiveItems(p.items_true.items)
        && (p.items_true.description || "").includes("array items were untyped"),
      JSON.stringify(p.items_true))
    check("empty items object gets permissive types",
      isPermissiveItems(p.empty_items.items),
      JSON.stringify(p.empty_items))
    check("description-only items keep the hint and gain permissive types",
      isPermissiveItems(p.desc_only.items)
        && p.desc_only.items.description === "paths",
      JSON.stringify(p.desc_only))
    check("items type is inferred from enum without inventing string on a typeless parent",
      p.from_enum.items.type === "string" && JSON.stringify(p.from_enum.items.enum) === JSON.stringify(["a", "b"]),
      JSON.stringify(p.from_enum))
    check("items with properties keep those properties and do not gain a forced type:object",
      p.from_props.items.type === undefined && p.from_props.items.properties.url.type === "string",
      JSON.stringify(p.from_props))
    check("tuple items are left as a list, with a hint, not collapsed to the first item",
      Array.isArray(p.tuple.items)
        && p.tuple.items.length === 2
        && p.tuple.items[0].type === "string"
        && p.tuple.items[1].type === "number"
        && (p.tuple.description || "").includes("tuple items were left as a list"),
      JSON.stringify(p.tuple))
    check("prefixItems tuples are left in place with a hint and gain a sibling items field",
      Array.isArray(p.prefix.prefixItems)
        && p.prefix.prefixItems.length === 2
        && p.prefix.items
        && (p.prefix.description || "").includes("tuple items were left as a list"),
      JSON.stringify(p.prefix))
    check("nullable array type is kept, and items are filled without dropping null",
      JSON.stringify(p.nullable.type) === JSON.stringify(["array", "null"])
        && p.nullable.items,
      JSON.stringify(p.nullable))
    check("nested typeless array items are filled recursively without forcing string when untyped",
      isPermissiveItems(p.nested.items.properties.tags.items),
      JSON.stringify(p.nested))
    check("contains also receives filled array items",
      isPermissiveItems(p.contains_arr.contains.items),
      JSON.stringify(p.contains_arr))
    check("array-items sanitizer is idempotent",
      JSON.stringify(sanitize(schema)) === JSON.stringify(schema))
  }

  {
    const schema = sanitize({
      type: "array",
      anyOf: [
        { type: "array", items: { type: "string" } },
        { type: "array", items: { type: "number" } },
      ],
    })
    check("multiple array combinator branches become an anyOf of their items, not just the first",
      schema.items && Array.isArray(schema.items.anyOf)
        && schema.items.anyOf.some((branch) => branch && branch.type === "string")
        && schema.items.anyOf.some((branch) => branch && branch.type === "number"),
      JSON.stringify(schema))
  }

  {
    const schema = sanitize({
      type: "array",
      items: { maxLength: 3 },
      anyOf: [
        { type: "array", items: { type: "string" } },
      ],
    })
    check("existing typeless items constraints are merged, not overwritten, when copying combinator items",
      schema.items.type === "string" && schema.items.maxLength === 3,
      JSON.stringify(schema))
  }

  {
    const schema = sanitize({
      type: "array",
      anyOf: [
        { type: "array", items: { type: "string" } },
        {},
      ],
    })
    check("anyOf with a typeless {} branch does not gain global items:string",
      isPermissiveItems(schema.items)
        && Array.isArray(schema.anyOf)
        && schema.anyOf.some((branch) => branch && Object.keys(branch).length === 0)
        && (schema.description || "").includes("array items were untyped"),
      JSON.stringify(schema))
  }

  {
    const schema = sanitize({
      type: "array",
      anyOf: [
        { type: "array", items: { type: "string" } },
        { type: "array" },
      ],
    })
    const onlyString = schema.items?.type === "string" && !schema.items.anyOf
    const allowsNumber = isPermissiveItems(schema.items)
      || (Array.isArray(schema.items?.anyOf) && schema.items.anyOf.some((branch) => (
        branch?.type === "number" || isPermissiveItems(branch) || Array.isArray(branch?.anyOf)
      )))
    check("anyOf with an items-less array branch does not narrow to items:string",
      !onlyString && allowsNumber,
      JSON.stringify(schema))
  }

  {
    const schema = sanitize({
      type: "array",
      items: { enum: [1, 1.5, null] },
    })
    check("mixed numeric enum does not get type:integer from the first sample",
      schema.items.type === "number" && JSON.stringify(schema.items.enum) === JSON.stringify([1, 1.5, null]),
      JSON.stringify(schema))
  }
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
  assert.deepEqual(heavySchema.properties.h79.properties, {})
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

test("normalizeToolCatalog and sanitizeInputSchema cache repeated inputs without cross-mode collisions", () => {
  const rawTools = [
    {
      name: "Read",
      description: "Read a file",
      input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
    {
      name: "Grep",
      description: "Search files",
      input_schema: { type: "object", properties: { query: { type: "string" } } },
    },
  ]
  const first = normalizeToolCatalog(rawTools)
  const second = normalizeToolCatalog(structuredClone(rawTools))
  assert.equal(first, second, "identical raw tool catalog should return cached normalized array")
  assert.equal(first.length, 2)

  // Named tool_choice filtering must not collide with unfiltered cache entry or empty-name tool_choice
  const onlyRead = normalizeToolCatalog(rawTools, { type: "tool", name: "Read" })
  assert.equal(onlyRead.length, 1)
  assert.equal(onlyRead[0].name, "Read")
  assert.equal(normalizeToolCatalog(structuredClone(rawTools), { type: "tool", name: "Read" }), onlyRead)

  assert.throws(
    () => normalizeToolCatalog(rawTools, { type: "tool", name: "" }),
    /Undeclared tool choice/,
  )

  // sanitizeInputSchema caches identical schema payloads by isRoot mode without colliding
  const sRoot1 = sanitizeInputSchema({ type: "string", pattern: "(?=a)" }, true)
  const sRoot2 = sanitizeInputSchema({ type: "string", pattern: "(?=a)" }, true)
  const sLeaf = sanitizeInputSchema({ type: "string", pattern: "(?=a)" }, false)
  assert.deepEqual(sRoot1, sRoot2)
  assert.equal(sRoot1.type, "object")
  assert.equal(sLeaf.type, "string")
  assert.notEqual(sRoot1.type, sLeaf.type)
})


