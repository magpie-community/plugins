// droid-diff.mjs holds the plugin's model table (index.mjs MODELS) to what a
// droid release offers, as droid-models.mjs reads it out of droid:
//
//   bun packages/factory/scripts/droid-diff.mjs out.json [version]
//
// prints a report in Markdown and exits 1 when they differ, 0 when the table
// is droid's, 2 when the file isn't such a dump. The tests hold the table to
// testdata/droid-<version>-models.json with the same diff, and the scheduled
// droid-models workflow runs it on each new droid release
// (scripts/droid-check.sh).
import { readFileSync } from "node:fs"

// LEFT_OUT are the picker's models the plugin doesn't offer, each with why.
// A new one droid adds is reported until it is offered or named here.
export const LEFT_OUT = {
  // droid picks the model itself, client side
  auto: "router",
  "auto-fast": "router",
  // in the picker, not released yet (unreleased: true)
  "garnet-07-15": "unreleased",
  "atlas-07-21": "unreleased",
  "aster-07-15": "unreleased",
  // offered only after the user accepts Factory's high-cost terms
  "gpt-6-astra-ultrafast": "opt-in",
  "gpt-6.1-sol-ultrafast": "opt-in",
  "gpt-6.2-astra-ultrafast": "opt-in",
  // the ultrafast service tier, which the plugin doesn't send
  "gpt-6.2-sol-ultrafast": "tier",
  // Responses on Google, a route the plugin has no wire for
  "muse-spark-1.3": "wire",
  // Responses on Amazon Bedrock (x-api-provider bedrock_openai), an
  // upstream the plugin has never sent a request to
  "ergo-1.0": "wire",
  // superseded by a newer model of the same line
  "claude-opus-4-7": "older",
  "claude-opus-4-6": "older",
  "claude-opus-4-5-20251101": "older",
  "claude-sonnet-4-5-20250929": "older",
  "gpt-5.5-pro": "older",
  "gpt-5.4-mini": "older",
  "gpt-5.2": "older",
  "gpt-5.2-codex": "older",
  "gpt-5.1-codex-max": "older",
  "grok-4.5": "older",
  "kimi-k2.5": "older",
  "glm-5.1": "older",
  "glm-5": "older",
  "glm-4.7": "older",
  "deepseek-v4-flash-0731": "older",
  "deepseek-v4-pro": "older",
  "claude-opus-4-7-fast": "older",
  "claude-opus-4-6-fast": "older",
  "gpt-5.4-mini-fast": "older",
}

// OFFERED_ANYWAY are offered models droid marks in a way that would leave
// them out, each with why they are offered.
export const OFFERED_ANYWAY = {
  // unreleased in droid since 1.7.0, whose registry the plugin took it from
  // with the other Fast Mode models (models.test.mjs, NEW_170)
  "gpt-5.6-sol-fast": "unreleased",
}

// OPT_IN_OFFERED are the terms a model is offered under all the same: Fable's
// data retention terms, which droid asks for every Fable model, Fable 5.1's
// too. A model behind Factory's high-cost terms is left out.
export const OPT_IN_OFFERED = new Set(["data_retention"])

// wireOf is the plugin's wire for a droid entry: the API droid sends it on.
export function wireOf(e) {
  if (e.apiEndpoint === "responses") return "responses"
  const p = e.apiModelProvider ?? e.provider
  if (p === "anthropic") return "anthropic"
  if (p === "openai" || p === "xai") return "responses"
  if (p === "generic-chat-completion-api") return "chat"
  if (p === "google") return "gemini"
  return p
}

// rowWire is a MODELS row's wire by the API it reaches.
function rowWire(row) {
  const api = row.wire.api
  if (api.endsWith("/a/v1")) return "anthropic"
  if (api.endsWith("/g/v1")) return "gemini"
  if (row.wire.npm === "@ai-sdk/openai") return "responses"
  return "chat"
}

// efforts as the plugin keeps them: droid's "off" is a model that may stop
// thinking, which the plugin names none or leaves out.
const efforts = (list) => (list ?? []).filter((e) => e !== "off" && e !== "none")

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// offers are a model's promotions that haven't ended at now, as text that
// compares by value: "50% 2026-10-13T16:00:00.000Z to 2026-12-01T08:00:00.000Z".
function offers(list, now) {
  const at = (t) => (t == null ? null : new Date(t).toISOString())
  return (list ?? [])
    .filter((p) => p.to == null || Date.parse(p.to) > now)
    .map((p) => `${Math.round(p.discount * 100)}% ${at(p.from)} to ${at(p.to) ?? "no end"}`)
    .sort()
}

// diff lists how the plugin's table differs from a droid dump ({picker,
// models}): a picker model neither offered nor left out for a reason, a
// reason for a model droid no longer has, an offered model droid no longer
// offers, and an offered model whose name, limits, efforts, images, price,
// promotions not ended at now, upstream, wire or sampling isn't droid's.
// plugin is index.mjs's _internal (MODELS, NO_SAMPLING, PROMOTIONS).
export function diff(dump, plugin, { now = Date.now(), leftOut = LEFT_OUT } = {}) {
  const rows = plugin.MODELS, noSampling = plugin.NO_SAMPLING
  const out = []
  const offered = new Map(rows.map((r) => [r.id, r]))
  const picker = new Set(dump.picker)
  for (const id of dump.picker) {
    if (offered.has(id) || leftOut[id]) continue
    const e = dump.models[id]
    out.push({ id, kind: "new", text: e ? `new in droid's picker: ${e.name}` : "new in droid's picker, with no registry entry", entry: e })
  }
  for (const id of Object.keys(leftOut))
    if (!picker.has(id)) out.push({ id, kind: "gone", text: "left out for a reason, and not in droid's picker" })
  for (const row of rows) {
    const e = dump.models[row.id]
    if (!picker.has(row.id) || !e) {
      out.push({ id: row.id, kind: "gone", text: "offered, and not in droid's picker" })
      continue
    }
    const why = []
    if (row.name !== e.name) why.push(`name ${row.name}, droid's ${e.name}`)
    // droid's limits as the table states them: the input (Claude, Gemini)
    // or input and output together (GPT); an entry without them is 0, 0
    if (e.input == null) {
      if (row.context !== 0 || row.output !== 0) why.push(`limits ${row.context}/${row.output}, droid states none`)
    } else {
      if (row.context !== e.input && row.context !== e.input + e.output)
        why.push(`context ${row.context}, droid's input ${e.input} and output ${e.output}`)
      if (row.output !== e.output) why.push(`output ${row.output}, droid's ${e.output}`)
    }
    if (!same(efforts(row.efforts), efforts(e.efforts))) why.push(`efforts ${row.efforts.join(" ")}, droid's ${(e.efforts ?? []).join(" ")}`)
    if (row.images !== e.images) why.push(`images ${row.images}, droid's ${e.images}`)
    if (row.rate !== e.rate) why.push(`rate ${row.rate}, droid's ${e.rate}`)
    const ours = offers(plugin.PROMOTIONS.filter((p) => p.id === row.id), now)
    const theirs = offers(e.promotions, now)
    if (!same(ours, theirs)) why.push(`promotions ${ours.join(", ") || "none"}, droid's ${theirs.join(", ") || "none"}`)
    if (row.upstream !== e.apiProviders?.[0]) why.push(`upstream ${row.upstream}, droid's ${e.apiProviders?.[0]}`)
    if (rowWire(row) !== wireOf(e)) why.push(`wire ${rowWire(row)}, droid's ${wireOf(e)}`)
    if (Boolean(e.noSampling) !== noSampling.has(row.id)) why.push(`sampling parameters ${noSampling.has(row.id) ? "left out" : "sent"}, droid's ${e.noSampling ? "left out" : "sent"}`)
    const terms = (e.optIn ?? []).filter((k) => !OPT_IN_OFFERED.has(k))
    if (terms.length) why.push(`droid offers it only after the user accepts ${terms.join(", ")} terms`)
    if (e.unreleased && OFFERED_ANYWAY[row.id] !== "unreleased") why.push("unreleased in droid")
    if (why.length) out.push({ id: row.id, kind: "changed", text: why.join("; "), entry: e })
  }
  return out
}

// report is the diff in Markdown, for the workflow's issue and its log.
export function report(found, version) {
  const head = `droid ${version}`
  if (!found.length) return `${head}: the factory plugin offers every model droid's /model picker does, as droid has it.\n`
  const lines = [`${head}'s /model picker differs from the factory plugin's model table (packages/factory/index.mjs MODELS):`, ""]
  for (const f of found) lines.push(`- \`${f.id}\` (${f.kind}): ${f.text}`)
  const entries = found.filter((f) => f.entry)
  if (entries.length) {
    lines.push("", "droid's registry entries for them:", "", "```json")
    lines.push(JSON.stringify(Object.fromEntries(entries.map((f) => [f.id, f.entry])), null, 1))
    lines.push("```")
  }
  lines.push("", "Offer each new model in MODELS (a promotion in PROMOTIONS), or name it in LEFT_OUT (packages/factory/scripts/droid-diff.mjs) with why, and record the dump as packages/factory/testdata/droid-<version>-models.json.")
  return lines.join("\n") + "\n"
}

if (import.meta.main) {
  const [file, version = "?"] = process.argv.slice(2)
  if (!file) {
    console.error("usage: bun droid-diff.mjs <droid-models.mjs output> [droid version]")
    process.exit(2)
  }
  // 1 is kept for "differs": a dump that can't be read is 2
  let dump
  try {
    dump = JSON.parse(readFileSync(file, "utf8"))
    if (!Array.isArray(dump.picker) || !dump.picker.length || !dump.models) throw new Error("no picker in it")
  } catch (err) {
    console.error(`droid-diff: ${file}: ${err.message}`)
    process.exit(2)
  }
  const { _internal } = await import("../index.mjs")
  const found = diff(dump, _internal)
  process.stdout.write(report(found, version))
  process.exit(found.length ? 1 : 0)
}
