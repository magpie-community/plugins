import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LOG_ARGS, MOST, TEXT_MOST, bumpsFromLog, changelogEntries, changesOf, cmp, entriesOf, subjectText } from "./changes.mjs"

// a commit as LOG_ARGS prints it: \x01<day>\t<subject>, then its diff
const commit = (day, subject, ...diffs) => `\x01${day}\t${subject}\n\n` + diffs.join("\n")
const bump = (dir, was, now, { to = dir, indent = "  " } = {}) =>
  [`diff --git a/packages/${dir}/package.json b/packages/${to}/package.json`, `--- a/packages/${dir}/package.json`, `+++ b/packages/${to}/package.json`, "@@ -3 +3 @@",
    ...(was ? [`-${indent}"version": "${was}",`] : []), `+${indent}"version": "${now}",`].join("\n")

test("each version comes from the commit that bumped package.json to it", () => {
  const log = [
    // newest first, as git log prints them
    commit("2026-11-30", "agy-cli 0.1.176: a resumed session's folder is kept", bump("agy-cli", "0.1.175", "0.1.176")),
    // a revert sets an old version again: the bump that made it stays its own
    commit("2026-11-29", "Revert \"agy-cli 0.1.175\"", bump("agy-cli", "0.1.175", "0.1.174")),
    commit("2026-11-28", "agy-cli 0.1.175, zed 0.1.8: rest a 429'd account (#1613)", bump("agy-cli", "0.1.174", "0.1.175"), bump("zed", "0.1.7", "0.1.8")),
    // a reformat that keeps the version, a dependency's version, and a
    // package.json deeper than a package's own say no version
    commit("2026-11-27", "all: tabs", bump("zed", "0.1.7", "0.1.7", { indent: "\t" }),
      ["diff --git a/packages/zed/package.json b/packages/zed/package.json", "@@ -9 +9 @@", '-    "version": "1.0.0"', '+    "version": "2.0.0"'].join("\n"),
      bump("zed/fixtures/x", "0.0.1", "0.0.2")),
    // a folder renamed: its versions are the new folder's
    commit("2026-11-26", "agy 0.1.174: renamed agy-cli", bump("agy", "0.1.173", "0.1.174", { to: "agy-cli" })),
    commit("2026-11-25", "agy 0.1.173: first", bump("agy", null, "0.1.173")),
    commit("2026-11-24", "zed 0.1.7: tab indent", bump("zed", "0.1.6", "0.1.7", { indent: "\t" })),
    commit("2026-11-23", "zed: a version that isn't one", bump("zed", "0.1.6", "next")),
  ].join("\n")
  const b = bumpsFromLog(log)
  expect(Object.keys(b).sort()).toEqual(["agy", "agy-cli", "zed"])
  expect([...b["agy-cli"]]).toEqual([
    ["0.1.176", { date: "2026-11-30", subject: "agy-cli 0.1.176: a resumed session's folder is kept" }],
    ["0.1.174", { date: "2026-11-26", subject: "agy 0.1.174: renamed agy-cli" }],
    ["0.1.175", { date: "2026-11-28", subject: "agy-cli 0.1.175, zed 0.1.8: rest a 429'd account (#1613)" }],
  ])
  expect([...b.zed.keys()]).toEqual(["0.1.8", "0.1.7"])
  expect(b.zed.get("0.1.7").date).toBe("2026-11-24")
  expect([...b.agy.keys()]).toEqual(["0.1.173"])
})

test("a CHANGELOG's sections, however its headings are written", () => {
  const md = [
    "# Changelog", "", "Everything that changed.", "",
    "## [0.2.6] — 2026-11-29", "", "### Fixed", "", "- the 4x model is named so (#1613)", "",
    "## 0.2.5 · 2026-11-10", "- quieter", "",
    "## v0.2.4 (2026-11-01)", "- older", "",
    "## 0.2.3", "", "## 0.2.2 - 2026-10-01", "- dated", "",
    "## Unreleased notes", "- not a version's",
    "## 0.2.1-beta.1", "- a pre-release",
  ].join("\n")
  expect(changelogEntries(md)).toEqual([
    { version: "0.2.6", date: "2026-11-29", text: "### Fixed\n\n- the 4x model is named so (#1613)" },
    { version: "0.2.5", date: "2026-11-10", text: "- quieter" },
    { version: "0.2.4", date: "2026-11-01", text: "- older" },
    // 0.2.3 says nothing, so it isn't an entry
    { version: "0.2.2", date: "2026-10-01", text: "- dated" },
    { version: "0.2.1-beta.1", date: "", text: "- a pre-release" },
  ])
})

test("a bump's subject after its name and version", () => {
  expect(subjectText("agy-cli 0.1.176: a folder is kept", "0.1.176")).toBe("a folder is kept")
  expect(subjectText("agy-cli 0.1.175, zed 0.1.8: rest it (#1613)", "0.1.8")).toBe("rest it (#1613)")
  // a prefix that doesn't name the version is part of what it says
  expect(subjectText("all: tabs", "0.1.7")).toBe("all: tabs")
  expect(subjectText("Revert \"x\"", "0.1.7")).toBe("Revert \"x\"")
})

test("versions are ordered as semver orders them", () => {
  const vs = ["0.1.9", "0.1.10", "0.2.0-beta.10", "0.2.0", "0.2.0-beta.9", "1.0.0", "0.2.0-alpha"]
  expect(vs.sort(cmp)).toEqual(["1.0.0", "0.2.0", "0.2.0-beta.10", "0.2.0-beta.9", "0.2.0-alpha", "0.1.10", "0.1.9"])
})

test("a package's list: CHANGELOG first, newest first, MOST at most, long texts cut", () => {
  const bumps = new Map()
  for (let i = 0; i < MOST + 10; i++) bumps.set(`0.1.${i}`, { date: "2026-11-01", subject: `x 0.1.${i}: change ${i}` })
  bumps.set("0.1.5", { date: "2026-11-05", subject: "x 0.1.5: from the commit" })
  const l = entriesOf(bumps, [
    { version: "0.1.59", date: "", text: "from the CHANGELOG" },
    { version: "0.1.58", date: "2026-11-20", text: "y".repeat(TEXT_MOST + 10) },
  ])
  expect(l.length).toBe(MOST)
  expect(l[0]).toEqual({ version: "0.1.59", date: "2026-11-01", text: "from the CHANGELOG" })
  expect(l[1].date).toBe("2026-11-20")
  expect(l[1].text.length).toBe(TEXT_MOST)
  expect(l[1].text.endsWith("…")).toBe(true)
  expect(l.at(-1).version).toBe(`0.1.${60 - MOST}`)
  expect(entriesOf(undefined, [])).toEqual([])
})

test("changes.json from a repository's history", () => {
  const root = mkdtempSync(join(tmpdir(), "changes-"))
  try {
    const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: "2026-11-30T12:00:00Z", GIT_AUTHOR_DATE: "2026-11-30T12:00:00Z" } })
    git("init", "-q")
    git("config", "user.email", "t@example.com")
    git("config", "user.name", "t")
    const pkg = (dir, manifest, changelog) => {
      mkdirSync(join(root, "packages", dir), { recursive: true })
      writeFileSync(join(root, "packages", dir, "package.json"), JSON.stringify(manifest, null, 2) + "\n")
      if (changelog) writeFileSync(join(root, "packages", dir, "CHANGELOG.md"), changelog)
    }
    pkg("agy-cli", { name: "@magpie-community/opencode-agy-cli-auth", version: "0.1.1" })
    pkg("tool", { name: "tool-private", version: "1.0.0", private: true })
    git("add", ".")
    git("commit", "-q", "-m", "agy-cli 0.1.1: first")
    pkg("agy-cli", { name: "@magpie-community/opencode-agy-cli-auth", version: "0.1.2" })
    pkg("office", { name: "@magpie-community/page-agent-office", version: "0.3.0" }, "# Changelog\n\n## 0.3.0 · 2026-11-29\n\n### Added\n\n- desks\n")
    git("add", ".")
    git("commit", "-q", "-m", "agy-cli 0.1.2, office 0.3.0: the 4x model (#1613)")
    expect(changesOf(root)).toEqual({
      "@magpie-community/opencode-agy-cli-auth": [
        { version: "0.1.2", date: "2026-11-30", text: "the 4x model (#1613)" },
        { version: "0.1.1", date: "2026-11-30", text: "first" },
      ],
      "@magpie-community/page-agent-office": [{ version: "0.3.0", date: "2026-11-29", text: "### Added\n\n- desks" }],
    })
    // and the log it reads is the one LOG_ARGS asks for
    expect(git(...LOG_ARGS)).toContain('+  "version": "0.1.2"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
