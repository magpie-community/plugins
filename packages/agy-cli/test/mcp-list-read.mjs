// plugins#1707: the bridge took a changed tool list as agy's as soon as it had
// written it, and sent the next prompt. The list goes to agy through the
// ide-tools server, the prompt through agy's stdin: on a loaded machine agy
// read the prompt first and refused the call to the new tool. The server now
// pings agy after the list, and tells the bridge once agy has answered.
//
// bun test ./mcp-list-read.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import net from "node:net"
import readline from "node:readline"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

const SERVER = fileURLToPath(new URL("../mcp-server.mjs", import.meta.url))
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The ide-tools server between a fake bridge and a fake agy. `said` is what
// reached each of them, in order; onPing answers agy's side.
async function withServer({ version, onPing }, fn) {
  const said = []
  const bridge = net.createServer((socket) => {
    readline.createInterface({ input: socket }).on("line", (line) => {
      const message = JSON.parse(line)
      if (message.kind === "watch") return
      said.push(message)
      const result = message.kind === "list" ? { tools: [{ name: "echo" }], ...(version ? { version } : {}) } : {}
      socket.end(JSON.stringify({ result }) + "\n")
    })
    socket.on("error", () => {})
  })
  await new Promise((resolve) => bridge.listen(0, "127.0.0.1", resolve))
  const child = spawn(process.execPath, [SERVER], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, AGY_BRIDGE_CONTROL_PORT: String(bridge.address().port), AGY_BRIDGE_TOKEN: "t" },
  })
  const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line)
    said.push(message)
    if (message.method === "ping") onPing?.(message, write)
  })
  const until = async (what, find) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await pause(10)) {
      if (said.some(find)) return
    }
    assert.fail(`${what} never came: ${JSON.stringify(said)}`)
  }
  try {
    await fn({ said, write, until })
  } finally {
    const gone = new Promise((resolve) => child.once("exit", resolve))
    child.kill()
    await gone
    await new Promise((resolve) => bridge.close(resolve))
  }
}

const listed = (message) => message.kind === "listed"
const at = (said, find) => said.findIndex(find)

for (const [how, reply] of [
  ["answers", { result: {} }],
  ["refuses", { error: { code: -32601, message: "Method not found" } }],
]) {
  test(`the bridge hears the list was read once agy ${how} the ping after it`, async () => {
    let release
    await withServer({
      version: 3,
      onPing: (message, write) => { release = () => write({ id: message.id, ...reply }) },
    }, async ({ said, write, until }) => {
      write({ id: 1, method: "tools/list", params: {} })
      await until("the ping", (message) => message.method === "ping")
      assert.ok(at(said, (message) => message.id === 1) < at(said, (message) => message.method === "ping"), "the list goes first")
      assert.deepEqual(said.find((message) => message.id === 1).result, { tools: [{ name: "echo" }] }, "agy sees the list only")
      assert.ok(!said.some(listed), "said before agy answered")
      release()
      await until("listed", listed)
      assert.equal(said.find(listed).version, 3)
      assert.ok(!said.some((message) => message.error), "agy's answer was taken for a request")
    })
  })
}

test("an agy that never answers a ping is waited for once, then not asked", async () => {
  await withServer({ version: 1 }, async ({ said, write, until }) => {
    write({ id: 1, method: "tools/list", params: {} })
    await until("listed", listed)
    write({ id: 2, method: "tools/list", params: {} })
    await until("the second listed", (message) => listed(message) && said.filter(listed).length === 2)
    assert.equal(said.filter((message) => message.method === "ping").length, 1)
  })
})

test("a bridge that names no version is told nothing", async () => {
  await withServer({}, async ({ said, write, until }) => {
    write({ id: 1, method: "tools/list", params: {} })
    write({ id: 2, method: "ping" })
    await until("the list", (message) => message.id === 1)
    await until("the answer to agy's own ping", (message) => message.id === 2)
    await pause(100)
    assert.ok(!said.some((message) => message.method === "ping" || listed(message)), JSON.stringify(said))
  })
})
