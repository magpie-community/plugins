// Every plugin runs in one process, magpie's plugin host. A pattern that goes
// back over the text for each way it could match holds that process, and with
// it every plugin's subscription, until it ends: 4,000 blanks in a model's
// text took one of Trae's patterns 13 seconds. These read hostile text with
// the functions that had such a pattern, and ordinary text for what they gave
// before.
//
// The functions aren't exported, so they are taken out of their file by name.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "packages")

// take is `ret` with the named top-level functions and one-line consts of a
// package's file in scope.
function take(file, names, ret) {
  const lines = readFileSync(join(packages, file), "utf8").split("\n")
  const out = names.map((name) => {
    const decl = new RegExp(`^(?:export )?(?:function ${name}\\(|const \\[?${name}\\b)`)
    const i = lines.findIndex((l) => decl.test(l))
    assert.ok(i >= 0, `${file} has no top-level ${name}: name what replaced it here`)
    const end = /^(?:export )?const/.test(lines[i]) ? i : lines.indexOf("}", i)
    return lines.slice(i, end + 1).join("\n").replace(/^export /, "")
  })
  return new Function(`${out.join("\n")}\nreturn ${ret}`)()
}

// pattern is the regular expression on the line of a file that holds `mark`,
// from its first / to the last one.
function pattern(file, mark) {
  const line = readFileSync(join(packages, file), "utf8").split("\n").find((l) => l.includes(mark))
  assert.ok(line, `${file} has no line with ${mark}: name what replaced it here`)
  const [, body, flags] = /[(=\s]\/(.+)\/([a-z]*)/.exec(line)
  return new RegExp(body, flags)
}

// Reading a case's text takes a few ms. The old patterns took 0.4 seconds
// (where the engine gives up) to minutes for it. A loaded machine can make one
// try slow, not five in a row.
const BAR = 300
function soon(name, read, text, want) {
  let took, got
  for (let tries = 0; tries < 5; tries++) {
    const start = performance.now()
    got = read(text)
    took = performance.now() - start
    if (took < BAR) break
  }
  assert.ok(took < BAR, `${name} took ${Math.round(took)} ms, five times over`)
  if (want !== undefined) assert.deepEqual(got, want, name)
}

const many = 200_000
const blanks = " ".repeat(many)

test("trae: a model's text with long runs of blanks, brackets and open tags", () => {
  const head = take("trae/index.mjs", ["PARAM_HEAD"], "(s) => PARAM_HEAD.exec(s)?.[0] ?? null")
  soon("parameter head", head, `{"name":"a"${blanks}`, null)
  soon("parameter head, brackets", head, `{"name":"a"${"} ".repeat(many / 2)}`)
  const cut = take("trae/index.mjs", ["CUTNAME"], "(s) => CUTNAME.test(s)")
  soon("cut name", cut, `Bash">${blanks}x`, false)
  assert.equal(cut(`Bash"> <parameter name="command">`), true)
  const glm = take("trae/index.mjs", ["GLM_SEP", "glmArgs"], "(s) => glmArgs(s)")
  soon("glm blanks", glm, `<arg_key>a${blanks}b`, [])
  soon("glm open tags", glm, "<arg_key>".repeat(many / 8), [])
  assert.deepEqual(glm("<arg_key>k</arg_key>\n<arg_value>v</arg_value>").map((x) => [...x]), [["k", "v"]])
  const at = take("trae/index.mjs", ["STRAY_CLOSE", "STRAY_MARK", "strayAt"], "(s) => { const m = strayAt(s); return m && [m.index, m[0]] }")
  const hold = take("trae/index.mjs", ["STRAY_CLOSE", "STRAY_MARK", "strayHold"], "strayHold")
  for (const run of [blanks, "}".repeat(many), "} ".repeat(many / 2), `${blanks}"`]) {
    soon("stray close", at, `${run}a`, null)
    soon("stray close held", hold, `${run}a`)
  }
  const bare = take("trae/index.mjs", ["bareEnd"], "bareEnd")
  soon("bare value", bare, `${"} ".repeat(many / 2)}a`, `${"} ".repeat(many / 2)}a`)
  soon("bare value's end", bare, `a${"} ".repeat(many / 2)}`, "a")
  const value = take("trae/index.mjs", ["valueEnd"], "valueEnd")
  soon("value", value, `"${blanks}`)
  soon("value, quotes", value, `" `.repeat(many / 2))
  const omits = take("trae/agentv3.mjs", ["omitsFork"], "omitsFork")
  soon("omits a fork", omits, "omit ".repeat(many / 5), false)
  assert.deepEqual([omits("You may omit this for a fork"), omits("a fork may omit it"), omits("omit it")], [true, false, false])
})

test("stepfun-studio: a model's text with long runs of blanks, < and open tags", () => {
  const file = "stepfun-studio/index.mjs"
  for (const name of ["TOOL_CALL_START_RE", "TOOL_CALL_END_RE"]) soon(name, take(file, [name], `(s) => ${name}.exec(s)`), "<".repeat(many), null)
  const tag = take(file, ["XML_TAG_END", "xmlTag"], "(s) => xmlTag(s, /<function/gi, 0)")
  soon("open tags", tag, "<function".repeat(many / 8), undefined)
  assert.deepEqual(tag("x<function\n<function=a>"), { index: 11, attrs: "=a", end: 23 })
  const word = take(file, ["xmlWord"], "(s) => xmlWord(s, 0, true)")
  soon("name after a tag", word, `a${blanks}b\n${blanks}c`, undefined)
  assert.deepEqual([word("\n read \n<"), word("read file"), word("a\nb<"), word(" ")], ["read", "read", undefined, ""])
})

test("sakana: a model's text with open tags and names", () => {
  const read = take("sakana/src/tool-parser.mjs", ["nameAttr", "parameters"], "parameters")
  const name = take("sakana/src/tool-parser.mjs", ["nameAttr", "toolCallName"], "toolCallName")
  soon("open tags", read, "<parameter ".repeat(many / 10), [])
  soon("open tags with names", read, `<parameter name="a">`.repeat(many / 20), [])
  soon("names in a tag", read, `<parameter ${`name="a" `.repeat(many / 9)}`, [])
  soon("quotes left open", read, `<parameter ${"name='".repeat(many / 6)}>`)
  soon("call's names", name, "<tool_call name=".repeat(many / 16), "")
  assert.deepEqual(read(`<parameter name="a">1</parameter><parameter x name='b c' y>2\n</parameter>`), [["a", "1"], ["b c", "2\n"]])
  assert.equal(name(`<tool_call id="1" name="read">`), "read")
})

test("a reply in a code fence that isn't closed", () => {
  const title = take("session-title/session-title.middleware.js", ["stripMarkdownFence"], "stripMarkdownFence")
  soon("session-title", title, `\`\`\`json${blanks}x`, `\`\`\`json${blanks}x`)
  assert.equal(title("```json\n{}\n```\n"), "{}")
})

test("reminders, notifications and pasted paths in a conversation", () => {
  const agy = take("agy-cli/index.mjs", ["wrappedReminder"], "wrappedReminder")
  soon("agy-cli", agy, `<system-reminder>${blanks}x`, null)
  assert.deepEqual([agy("<system-reminder>\n a\n</system-reminder>"), agy("<system-reminder></system-reminder>"), agy("<system-reminder>")], ["a", "", null])
  const only = take("notify/turn.mjs", ["REMINDER_OPENS", "reminderOnly"], "reminderOnly")
  soon("notify", only, `${"<system-reminder></system-reminder>".repeat(5000)}x`, false)
  assert.equal(only("<system-reminder>a</system-reminder>\n<system-reminder>b</system-reminder>\n"), true)
  const upTo = take("notify/turn.mjs", ["upToLast"], "upToLast")
  assert.deepEqual([upTo("a</b>c", "</b>"), upTo("abcdef", "</b>")], ["a</b>", "abc"])
  const paths = take("codex-image-history/codex-image-history.middleware.js", ["IMAGE_ENDING", "imagePaths"], "imagePaths")
  soon("image paths, slashes", paths, "/".repeat(many), [])
  soon("image paths, folders", paths, "/a".repeat(many / 2), [])
  soon("image paths, words", paths, "/a ".repeat(many / 3), [])
  assert.deepEqual(paths("see /tmp/a b.png， C:\\x\\y z.jpg and\n/no/image.txt"), ["/tmp/a b.png", "C:\\x\\y z.jpg"])
  const spans = take("codearts/client-profile.mjs", ["reminderSpans", "canonicalText"], "canonicalText")
  soon("codearts, blanks", spans, `${blanks}x<system-reminder>y</system-reminder>z`)
  soon("codearts, open tags", spans, "<system-reminder ".repeat(many / 5))
})

test("a bearer followed by blanks is masked, or left, at once", () => {
  for (const file of ["raccoon/index.mjs", "meoo/src/meoo.mjs", "tabbit/src/api.mjs", "inkstone/lib/protocol.mjs"]) {
    const re = pattern(file, "earer(?:\\s|%20)+".replace("earer(", file.startsWith("inkstone") ? "earer(" : "earer)("))
    // one after another: the engine gives one of them up after 0.4 seconds
    soon(file, (s) => s.replace(re, "…"), `bearer${" ".repeat(60)}"`.repeat(100), `bearer${" ".repeat(60)}"`.repeat(100))
    assert.equal("Bearer %20 abcdefghijklmnop".replace(re, "…"), "…")
  }
})
