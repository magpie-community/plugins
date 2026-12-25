// plugins#2958: a message the user steers in is a step of its own (14) between
// two model steps. liveReply read model steps alone, so the step after it
// looked like agy turning the step before down and the model writing again, and
// RETRIED was put in the thinking where nothing was retried.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { expect, test } from "bun:test"
import { liveReply } from "./live.mjs"
import { writeConversation } from "./seed.mjs"

test("a steered message between two model steps is not a retry (#2958)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-steer-"))
  try {
    const id = writeConversation(home, [
      { role: "user", text: "first" },
      { role: "model", text: "one" },
      { role: "user", text: "steered in" },
      { role: "model", text: "two" },
    ])
    // no call of the client's ended either step, which is what used to make the
    // second one read as a retry
    const live = liveReply(home, id, -1, new Set())
    expect(live.text).toBe("one\n\ntwo")
    expect(live.thinking).not.toContain("trying again")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("a model step after one agy turned down is still a retry (#2958)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-steer2-"))
  try {
    const id = writeConversation(home, [
      { role: "user", text: "first" },
      { role: "model", text: "one" },
      { role: "model", text: "again" },
    ])
    const live = liveReply(home, id, -1, new Set())
    expect(live.text).toBe("one\n\nagain")
    expect(live.thinking).toContain("trying again")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
