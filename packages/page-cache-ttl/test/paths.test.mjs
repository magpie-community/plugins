import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { magpieConfigDir, usageLog } from "../lib/paths.mjs"

test("uses XDG_CONFIG_HOME for Magpie's config directory", () => {
  assert.equal(magpieConfigDir({ XDG_CONFIG_HOME: "/tmp/xdg" }, "/not/magpie", "/home/example"), "/tmp/xdg/magpie")
})

test("recognizes a portable Magpie config from the host working directory", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "magpie-config-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(path.join(dir, "plugins.json"), "{}\n")
  assert.equal(magpieConfigDir({}, dir, "/home/example"), dir)
})

test("explicit usage file wins over environment and default", () => {
  assert.equal(usageLog({ usageFile: "/tmp/explicit.jsonl" }, { USAGE_JSONL: "/tmp/env.jsonl" }, "/tmp/config"), "/tmp/explicit.jsonl")
  assert.equal(usageLog({}, { USAGE_JSONL: "/tmp/env.jsonl" }, "/tmp/config"), "/tmp/env.jsonl")
  assert.equal(usageLog({}, {}, "/tmp/config"), "/tmp/config/usage.jsonl")
})
