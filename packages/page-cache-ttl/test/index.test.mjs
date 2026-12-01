import test from "node:test"
import assert from "node:assert/strict"

import { createPlugin } from "../lib/plugin.mjs"

test("a port a previous host still holds is waited out", async () => {
  let attempts = 0
  const plugin = createPlugin(async () => {
    attempts++
    if (attempts === 1) {
      const error = new Error("in use")
      error.code = "EADDRINUSE"
      throw error
    }
    return { ready: Promise.resolve(3497), server: { close() {} } }
  })
  assert.deepEqual(await plugin.server({}, { port: 3497 }), { ok: true, port: 3497 })
  assert.equal(attempts, 2)
})

test("a transient startup failure can be retried", async () => {
  let attempts = 0
  const plugin = createPlugin(async () => {
    attempts++
    if (attempts === 1) throw new Error("port busy")
    return { ready: Promise.resolve(3497), port: 3497 }
  })

  await assert.rejects(plugin.server({}, { port: 3497 }), /port busy/)
  assert.deepEqual(await plugin.server({}, { port: 3497 }), { ok: true, port: 3497 })
  assert.equal(attempts, 2)
})
