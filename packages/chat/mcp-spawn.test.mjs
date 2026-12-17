// The MCP client starts a stdio server with the command the user named in
// their magpie config. On Windows that command is usually a .cmd shim (npx,
// uvx, anything npm installs), and Node and Bun refuse to spawn one without
// a shell: the spawn fails at once with EINVAL (#2600).
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { platform, tmpdir } from "node:os"
import { join } from "node:path"
import { callTool, closeAll, listTools } from "./lib/mcp.mjs"
import { cmdLine, resolveCommand, spawnSpec } from "./lib/mcp-spawn.mjs"

const WIN = platform() === "win32"

// A tiny MCP server: it answers initialize, tools/list and tools/call over
// stdio, and nothing else.
const SERVER = [
  'let buf = ""',
  'process.stdin.setEncoding("utf8")',
  'process.stdin.on("data", (chunk) => {',
  '  buf += chunk',
  '  let i',
  '  while ((i = buf.indexOf("\\n")) >= 0) {',
  '    const line = buf.slice(0, i).trim()',
  '    buf = buf.slice(i + 1)',
  '    if (!line) continue',
  '    let msg',
  '    try { msg = JSON.parse(line) } catch { continue }',
  '    if (msg.id === undefined || msg.id === null) continue',
  '    if (msg.method === "initialize")',
  '      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } })',
  '    else if (msg.method === "tools/list")',
  '      send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }] } })',
  '    else if (msg.method === "tools/call")',
  '      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "pong" }] } })',
  '  }',
  '})',
'process.stdin.on("end", () => process.exit(0))',
'function send(msg) { process.stdout.write(JSON.stringify(msg) + "\\n") }',
].join("\n")

let tmp
const outside = process.env.XDG_CONFIG_HOME

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "chat-mcp-"))
  // the client's workspace goes here, not in the real home
  process.env.XDG_CONFIG_HOME = tmp
})
afterAll(async () => {
  await closeAll()
  if (outside === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = outside
  // the server that was killed may still hold its working directory
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    /* the OS temp folder cleans itself up */
  }
})

/* ---- the decision itself: runs on every platform ---- */

// what a Windows machine has on PATH: npx is a .cmd shim, node is an .exe
const NPM_DIR = "C:\\Users\\a\\AppData\\Roaming\\npm"
const BIN_DIR = "C:\\tools\\bin"
const winEnv = { PATH: `${NPM_DIR};${BIN_DIR}`, PATHEXT: ".COM;.EXE;.BAT;.CMD" }
const onDisk = new Set([`${NPM_DIR}\\npx.cmd`, `${BIN_DIR}\\node.exe`, `${BIN_DIR}\\server.exe`, `${BIN_DIR}\\server.cmd`].map((p) => p.toLowerCase()))
// Windows 的文件名不认大小写
const exists = (p) => onDisk.has(String(p).toLowerCase())

test("a bare command that is a .cmd shim on PATH goes through cmd.exe (#2600)", () => {
  const spec = spawnSpec("npx", ["-y", "@scope/server"], { platform: "win32", env: winEnv, exists })
  expect(spec.file).toBe("cmd.exe")
  expect(spec.args.slice(0, 4)).toEqual(["/d", "/v:off", "/s", "/c"])
  expect(spec.args[4]).toBe('"C:\\Users\\a\\AppData\\Roaming\\npm\\npx.cmd ^"-y^" ^"@scope/server^""')
  expect(spec.options.windowsVerbatimArguments).toBe(true)
})

test("a command that resolves to an .exe is spawned as it is (#2600)", () => {
  const spec = spawnSpec("node", ["server.js"], { platform: "win32", env: winEnv, exists })
  expect(spec.file).toBe(`${BIN_DIR}\\node.exe`)
  expect(spec.args).toEqual(["server.js"])
  expect(spec.options).toEqual({})
})

test("PATHEXT decides which file a command name is (#2600)", () => {
  // server.exe comes before server.cmd, as PATHEXT says
  expect(resolveCommand("server", { env: winEnv, exists })).toBe(`${BIN_DIR}\\server.exe`)
  // a name that is on no PATH at all is left alone: the spawn says it is missing
  expect(resolveCommand("uvx", { env: winEnv, exists })).toBe("uvx")
  expect(spawnSpec("uvx", [], { platform: "win32", env: winEnv, exists }).file).toBe("uvx")
})

test("a command that is a .cmd path goes through cmd.exe too (#2600)", () => {
  const spec = spawnSpec("C:\\tools\\bin\\server.cmd", [], { platform: "win32", env: winEnv, exists })
  expect(spec.file).toBe("cmd.exe")
  expect(spec.args[4]).toBe('"C:\\tools\\bin\\server.cmd"')
})

test("off Windows the command is spawned as it is (#2600)", () => {
  const spec = spawnSpec("npx", ["-y"], { platform: "linux", env: winEnv, exists })
  expect(spec.file).toBe("npx")
  expect(spec.args).toEqual(["-y"])
  expect(spec.options).toEqual({})
})

test("cmdLine quotes the path and the arguments for cmd.exe (#2600)", () => {
  expect(cmdLine("C:\\Users\\a b\\npx.cmd", ["status"])).toBe('"C:\\Users\\a^ b\\npx.cmd ^"status^""')
  expect(cmdLine("C:\\x.cmd", ['a "b"', "c&d", "e\\"])).toBe('"C:\\x.cmd ^"a^ \\^"b\\^"^" ^"c^&d^" ^"e\\\\^""')
})

/* ---- on Windows, for real ---- */

test.skipIf(!WIN)("Windows: an MCP server that is a .cmd shim starts, lists its tools and answers a call (#2600)", async () => {
  // a folder with a space and an ampersand: cmd.exe has to quote the path
  const dir = join(tmp, "mcp server & co")
  mkdirSync(dir, { recursive: true })
  const server = join(dir, "server.mjs")
  const shim = join(dir, "server.cmd")
  writeFileSync(server, SERVER)
  writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${server}" %*\r\n`)
  const target = { name: "shim", transport: "stdio", command: shim, args: [] }
  const tools = await listTools(target)
  expect(tools.map((t) => t.name)).toEqual(["ping"])
  const called = await callTool(target, "ping", {})
  expect(called.text).toBe("pong")
}, 30_000)

test.skipIf(!WIN)("Windows: an MCP server named as it is on PATH, a .cmd shim, starts (#2600)", async () => {
  // the way a user writes it: "npx", not the path of npx.cmd
  const dir = join(tmp, "npm bin")
  mkdirSync(dir, { recursive: true })
  const server = join(dir, "server.mjs")
  writeFileSync(server, SERVER)
  writeFileSync(join(dir, "mcp-server.cmd"), `@echo off\r\n"${process.execPath}" "${server}" %*\r\n`)
  const target = {
    name: "onpath",
    transport: "stdio",
    command: "mcp-server",
    args: [],
    env: { PATH: `${dir};${process.env.PATH ?? ""}` },
  }
  const tools = await listTools(target)
  expect(tools.map((t) => t.name)).toEqual(["ping"])
}, 30_000)
