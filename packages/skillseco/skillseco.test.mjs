import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SkillsecoTools } from "./index.mjs"
import { summarizeLedger, summarizeShadow } from "./status.mjs"
import { trimCheckup } from "./checkup.mjs"

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "skillseco-test-"))
  const ledger = [
    { task: "secret task text", composition: ["tdd", "review"], outcome: "success", baseline_outcome: "partial", class: "gain", note: "private" },
    { task: "another", composition: ["tdd"], outcome: "failure", baseline_outcome: null, class: "regression" },
    { task: "third", composition: ["review"], outcome: "partial" },
  ]
  writeFileSync(join(dir, "ledger.jsonl"), ledger.map((r) => JSON.stringify(r)).join("\n") + "\n{torn")
  const shadow = [
    { proposal: { layer: "L2", kind: "niche_duplicate", a: "x", b: "y", action: "merge_or_differentiate" }, adjudication: null },
    { proposal: { layer: "L2", kind: "niche_duplicate", a: "x", b: "y", action: "merge_or_differentiate", similarity: 0.9 }, adjudication: null },
    { proposal: { layer: "L1", kind: "toxicity", skill: "z", action: "cold" }, adjudication: "accept" },
  ]
  writeFileSync(join(dir, "organize-shadow.jsonl"), shadow.map((r) => JSON.stringify(r)).join("\n"))
  return dir
}

test("status aggregates the ledger and never returns task text", async () => {
  const dir = fixture()
  try {
    const { tool } = await SkillsecoTools({}, { state_dir: dir })
    const out = await tool.status.execute({})
    expect(out.installed).toBe(true)
    expect(out.entries).toBe(3)
    expect(out.outcomes).toEqual({ success: 1, failure: 1, partial: 1 })
    expect(out.baseline_coverage).toBe(0.333)
    expect(out.gains).toBe(1)
    expect(out.regressions).toBe(1)
    expect(out.skills[0]).toEqual({ skill: "review", runs: 2, success: 1, partial: 1, failure: 0 })
    expect(JSON.stringify(out)).not.toContain("secret task text")
    expect(JSON.stringify(out)).not.toContain("private")
    // duplicate shadow proposal counted once
    expect(out.shadow).toEqual({ proposals: 2, pending: 1, adjudicated: 1, pending_kinds: { niche_duplicate: 1 } })
    const one = await tool.status.execute({ skills: ["tdd"] })
    expect(one.skills).toEqual([{ skill: "tdd", runs: 2, success: 1, partial: 0, failure: 1 }])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("status with no ledger says so, with the install hint", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skillseco-empty-"))
  try {
    const { tool } = await SkillsecoTools({}, { state_dir: dir })
    const out = await tool.status.execute({})
    expect(out.installed).toBe(false)
    expect(out.hint).toContain("pip install skillseco")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("checkup runs the fixed CLI command and trims the report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skillseco-cli-"))
  try {
    const bin = join(dir, "skillseco")
    writeFileSync(
      bin,
      `#!/bin/sh\n[ "$1 $2 $3" = "checkup --format json" ] || exit 9\ncat <<'JSON'\n{"overall_score":74.4,"grade":"B","dimensions":{"evidence":{"score":15.2}},"population":{"total":92},"top_actions":["a","b","c","d"],"issues":[{"severity":"high","dimension":"evidence","title":"thin","detail":"x"}]}\nJSON\n`,
    )
    chmodSync(bin, 0o755)
    const { tool } = await SkillsecoTools({}, { cli: bin })
    const out = await tool.checkup.execute({})
    expect(out.installed).toBe(true)
    expect(out.overall_score).toBe(74.4)
    expect(out.top_actions).toEqual(["a", "b", "c"])
    expect(out.issues).toEqual([{ severity: "high", dimension: "evidence", title: "thin" }])
    expect(out.summary).toContain("74.4 (B)")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("checkup without the CLI says so plainly", async () => {
  const { tool } = await SkillsecoTools({}, { cli: "/nonexistent/skillseco" })
  const out = await tool.checkup.execute({})
  expect(out.installed).toBe(false)
  expect(out.hint).toContain("pip install skillseco")
})

test("summaries tolerate junk rows", () => {
  expect(summarizeLedger([null, 42, { outcome: "success" }]).entries).toBe(3)
  expect(summarizeShadow([{ proposal: null }, {}]).proposals).toBe(0)
  expect(trimCheckup(null)).toBeNull()
})
