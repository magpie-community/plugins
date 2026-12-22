// status.mjs — zero-token SkillsEco ledger summary, read from the local
// ledger the skillseco CLI writes on this computer (~/.skillseco/).
//
// Aggregates only: counts, outcome mix, baseline coverage, per-skill run
// counts and pending shadow proposals. Task text and notes from the
// ledger are never returned — they are the user's work history, and an
// agent asking "how is my skill population doing" does not need them.
// No network, no writes.
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const MAX_SKILLS = 25
const MAX_BYTES = 8 * 1024 * 1024
const MAX_LINES = 20000

export function expandHome(p) {
  if (typeof p !== "string" || !p) return null
  if (p === "~") return homedir()
  if (p.startsWith("~/")) return join(homedir(), p.slice(2))
  return p
}

function readJsonl(path) {
  let st
  try {
    st = statSync(path)
  } catch {
    return null
  }
  if (!st.isFile() || st.size > MAX_BYTES) return { tooLarge: true, rows: [] }
  const rows = []
  for (const line of readFileSync(path, "utf8").split("\n").slice(-MAX_LINES)) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line))
    } catch {
      // a torn last line from a concurrent append is not an error
    }
  }
  return { rows }
}

export function summarizeLedger(rows) {
  const outcomes = {}
  const perSkill = new Map()
  let withBaseline = 0
  let regressions = 0
  let gains = 0
  for (const r of rows) {
    if (!r || typeof r !== "object") continue
    const outcome = typeof r.outcome === "string" ? r.outcome : "unknown"
    outcomes[outcome] = (outcomes[outcome] || 0) + 1
    if (r.baseline_outcome) withBaseline++
    if (r.class === "regression") regressions++
    if (r.class === "gain") gains++
    const comp = Array.isArray(r.composition) ? r.composition : []
    for (const name of comp) {
      if (typeof name !== "string") continue
      const s = perSkill.get(name) || { skill: name, runs: 0, success: 0, partial: 0, failure: 0 }
      s.runs++
      if (outcome === "success" || outcome === "partial" || outcome === "failure") s[outcome]++
      perSkill.set(name, s)
    }
  }
  const skills = [...perSkill.values()].sort((a, b) => b.runs - a.runs || a.skill.localeCompare(b.skill))
  return {
    entries: rows.length,
    outcomes,
    baseline_coverage: rows.length ? +(withBaseline / rows.length).toFixed(3) : 0,
    gains,
    regressions,
    skills_tracked: skills.length,
    skills,
  }
}

export function summarizeShadow(rows) {
  const seen = new Set()
  let pending = 0
  let adjudicated = 0
  const kinds = {}
  for (const r of rows) {
    const p = r?.proposal
    if (!p || typeof p !== "object") continue
    const key = [p.layer, p.kind, p.a, p.b, p.skill, p.action].filter(Boolean).join("|")
    if (seen.has(key)) continue
    seen.add(key)
    if (r.adjudication) adjudicated++
    else {
      pending++
      const kind = typeof p.kind === "string" ? p.kind : "unknown"
      kinds[kind] = (kinds[kind] || 0) + 1
    }
  }
  return { proposals: seen.size, pending, adjudicated, pending_kinds: kinds }
}

export function readStatus(args = {}, { options } = {}) {
  const dir = expandHome(options?.state_dir) || join(homedir(), ".skillseco")
  const ledgerPath = expandHome(options?.ledger_file) || join(dir, "ledger.jsonl")
  const ledger = readJsonl(ledgerPath)
  if (!ledger) {
    return {
      installed: false,
      summary: "no SkillsEco ledger on this computer yet",
      hint: "pip install skillseco, then record runs (skillseco record / capture) — or point the ledger_file option at your ledger.jsonl",
    }
  }
  if (ledger.tooLarge) return { installed: true, summary: "ledger too large to summarize here; run skillseco report locally" }
  const s = summarizeLedger(ledger.rows)
  const wanted = Array.isArray(args.skills) ? args.skills.filter((x) => typeof x === "string").slice(0, MAX_SKILLS) : null
  const shadow = readJsonl(join(dir, "organize-shadow.jsonl"))
  return {
    installed: true,
    entries: s.entries,
    outcomes: s.outcomes,
    baseline_coverage: s.baseline_coverage,
    gains: s.gains,
    regressions: s.regressions,
    skills_tracked: s.skills_tracked,
    skills: wanted ? s.skills.filter((x) => wanted.includes(x.skill)) : s.skills.slice(0, MAX_SKILLS),
    shadow: shadow && !shadow.tooLarge ? summarizeShadow(shadow.rows) : null,
    summary:
      `${s.entries} ledger entries, ${s.skills_tracked} skills tracked, ` +
      `baseline coverage ${(s.baseline_coverage * 100).toFixed(0)}%` +
      (shadow ? `, ${summarizeShadow(shadow.rows).pending} shadow proposals awaiting adjudication` : ""),
  }
}
