import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { writeDefaultAgentFiles } from "../default-agent.mjs"
import { turnPolicy } from "../read-policy.mjs"
import { MCP_SERVER } from "../tool-names.mjs"

const IS_WIN = process.platform === "win32"
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN = path.resolve(HERE, "..")
const GATE = path.join(PLUGIN, "tool-gate.mjs")
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-policy 中文 "))
const WS = path.join(TEMP, "workspace 中文")
const ATTACHMENTS = path.join(WS, "attachments")
const PDF1 = path.join(ATTACHMENTS, "first.pdf")
const PDF2 = path.join(ATTACHMENTS, "second.pdf")

fs.mkdirSync(ATTACHMENTS, { recursive: true })
fs.writeFileSync(PDF1, "%PDF-1.4\n")
fs.writeFileSync(PDF2, "%PDF-1.4\n")

afterAll(() => fs.rmSync(TEMP, { recursive: true, force: true }))

const denial = ["read_file(*)", "write_file(*)", "command(*)", "execute_url(*)"]

function refusalStatus(run) {
  try {
    run()
    return 0
  } catch (error) {
    return error?.status
  }
}

function refusalOf(run) {
  try {
    run()
  } catch (error) {
    return error
  }
  return null
}

function runGate(allowed, toolCall, raw = null) {
  const result = spawnSync(process.execPath, [GATE, ...allowed], {
    input: raw ?? JSON.stringify({ toolCall }),
    encoding: "utf8",
    windowsHide: true,
  })
  if (result.status !== 0) throw new Error(`tool-gate exited ${result.status}: ${result.stderr}`)
  return JSON.parse(result.stdout).decision
}

describe("turnPolicy", () => {
  test("no PDF without tools is byte-for-byte the current settings and hook list", () => {
    const policy = turnPolicy({ ws: WS, readable: [], withTools: false })
    const settings = { trustedWorkspaces: [WS], permissions: { deny: denial } }
    expect(JSON.stringify(policy.settings)).toBe(JSON.stringify(settings))
    expect(JSON.stringify(policy.hookAllowed)).toBe("[]")
    expect(policy.instructions).toBe("")
    expect(policy.pdfMode).toBe(false)
  })

  test("no PDF with tools is byte-for-byte the current settings and hook list", () => {
    const policy = turnPolicy({ ws: WS, readable: [], withTools: true })
    const settings = {
      trustedWorkspaces: [WS],
      permissions: { allow: [`mcp(${MCP_SERVER}/*)`], deny: denial },
    }
    expect(JSON.stringify(policy.settings)).toBe(JSON.stringify(settings))
    expect(JSON.stringify(policy.hookAllowed)).toBe(JSON.stringify([`mcp_${MCP_SERVER}_*`]))
    expect(policy.instructions).toBe("")
    expect(policy.pdfMode).toBe(false)
  })

  test("PDF without tools opens only each exact file", () => {
    const policy = turnPolicy({ ws: WS, readable: [PDF1, PDF2], withTools: false })
    const settings = {
      trustedWorkspaces: [WS],
      agentMode: "",
      permissions: {
        allow: [`read_file(${PDF1})`, `read_file(${PDF2})`],
        deny: denial.slice(1),
      },
    }
    expect(JSON.stringify(policy.settings)).toBe(JSON.stringify(settings))
    expect(JSON.stringify(policy.hookAllowed)).toBe(JSON.stringify([`read_file=${PDF1}`, `read_file=${PDF2}`]))
    expect(policy.instructions).toContain(PDF1)
    expect(policy.instructions).toContain(PDF2)
    expect(policy.instructions).toContain("read_file")
    expect(policy.pdfMode).toBe(true)
  })

  test("PDF with tools keeps the MCP grant and adds the exact files", () => {
    const policy = turnPolicy({ ws: WS, readable: [PDF1], withTools: true })
    const settings = {
      trustedWorkspaces: [WS],
      agentMode: "",
      permissions: {
        allow: [`mcp(${MCP_SERVER}/*)`, `read_file(${PDF1})`],
        deny: denial.slice(1),
      },
    }
    expect(JSON.stringify(policy.settings)).toBe(JSON.stringify(settings))
    expect(JSON.stringify(policy.hookAllowed)).toBe(JSON.stringify([`mcp_${MCP_SERVER}_*`, `read_file=${PDF1}`]))
    expect(policy.pdfMode).toBe(true)
  })

  test("rejects a relative readable path", () => {
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: ["attachments/first.pdf"] }))).toBe(500)
  })

  test("rejects a readable path outside ws/attachments", () => {
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [path.join(TEMP, "outside.pdf")] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [path.join(WS, "attachments-evil", "x.pdf")] }))).toBe(500)
  })

  test("rejects traversal, UNC and relative workspaces", () => {
    const traversal = `${ATTACHMENTS}${path.sep}..${path.sep}outside.pdf`
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [traversal] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: "relative", readable: [PDF1] }))).toBe(500)
    if (IS_WIN) {
      expect(refusalStatus(() => turnPolicy({ ws: WS, readable: ["\\\\server\\share\\x.pdf"] }))).toBe(500)
    }
  })

  test("rejects a caller without an options object as a Refusal", () => {
    for (const run of [
      () => turnPolicy(),
      () => turnPolicy(null),
      () => turnPolicy("workspace"),
      () => turnPolicy([]),
    ]) {
      const error = refusalOf(run)
      expect(error?.name).toBe("Refusal")
      expect(error?.status).toBe(500)
    }
  })

  test("rejects quotes, control characters and isolated surrogates", () => {
    const quotedWs = IS_WIN ? 'C:\\tmp\\a"b' : path.join(TEMP, 'a"b')
    expect(refusalStatus(() => turnPolicy({ ws: quotedWs }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [path.join(ATTACHMENTS, 'a"b.pdf')] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [path.join(ATTACHMENTS, "a\nb.pdf")] }))).toBe(500)
    const surrogateWs = IS_WIN ? "C:\\tmp\\a\uD800b" : path.join(TEMP, "a\uD800b")
    expect(refusalStatus(() => turnPolicy({ ws: surrogateWs }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [`${ATTACHMENTS}\\a\uD800b.pdf`] }))).toBe(500)
  })

  test("rejects UNC and dot-dot workspaces", () => {
    expect(refusalStatus(() => turnPolicy({ ws: "\\\\server\\share\\ws", readable: [] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: "//server/share/ws", readable: [] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: "C:\\a\\..\\b", readable: [] }))).toBe(500)
  })

  test.skipIf(!IS_WIN)("rejects a workspace with cmd metacharacters", () => {
    expect(refusalStatus(() => turnPolicy({ ws: "C:\\tmp\\a&b", readable: [] }))).toBe(500)
    for (const ch of [";", ",", "=", "%", "!", "^", "|", "(", ")", "@", "<", ">"]) {
      expect(refusalStatus(() => turnPolicy({ ws: `C:\\tmp\\a${ch}b`, readable: [] }))).toBe(500)
    }
  })

  test.skipIf(!IS_WIN)("rejects drive-less root-relative workspaces and files", () => {
    expect(refusalStatus(() => turnPolicy({ ws: "/driveless-ws", readable: [] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: "\\driveless-ws", readable: [] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [PDF1.slice(2)] }))).toBe(500)
    expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [PDF1.replace(/\\/g, "/").slice(2)] }))).toBe(500)
  })

  test("rejects readable paths ending in a separator, dot or space", () => {
    for (const suffix of ["/", "\\", ".", " "]) {
      expect(refusalStatus(() => turnPolicy({ ws: WS, readable: [PDF1 + suffix] }))).toBe(500)
    }
  })
})

describe("tool-gate subprocess", () => {
  const readCall = (value, extra = {}) => ({
    name: "read_file",
    args: { Path: value, ...extra },
  })

  test("allows the existing MCP prefix", () => {
    expect(runGate(["mcp_magpie_*"], { name: "mcp_magpie_search", args: {} })).toBe("allow")
  })

  test("allows read_file only with the exact absolute Path", () => {
    expect(runGate([`read_file=${PDF1}`], readCall(PDF1))).toBe("allow")
    expect(runGate([`read_file=${PDF1}`], readCall(PDF1.replace(/\\/g, "/")))).toBe("allow")
  })

  test("Windows compares the Path case-insensitively", () => {
    const decision = runGate([`read_file=${PDF1}`], readCall(PDF1.toUpperCase()))
    expect(decision).toBe(IS_WIN ? "allow" : "deny")
  })

  test.each([
    ["view_file with the exact Path", "view_file", { Path: PDF1 }],
    ["relative Path", "read_file", { Path: "attachments/first.pdf" }],
    ["traversal Path", "read_file", { Path: `${ATTACHMENTS}\\..\\outside.pdf` }],
    ["UNC Path", "read_file", { Path: "\\\\server\\share\\first.pdf" }],
    ["path in another field only", "read_file", { File: PDF1 }],
    ["non-string Path", "read_file", { Path: [PDF1] }],
    ["another agy tool", "command", { Path: PDF1 }],
  ])("denies %s", (_label, name, args) => {
    expect(runGate([`read_file=${PDF1}`], { name, args })).toBe("deny")
  })

  test("does not inspect other fields when Path is exact", () => {
    expect(runGate([`read_file=${PDF1}`], readCall(PDF1, { Note: "C:\\Windows\\win.ini" }))).toBe("allow")
  })

  test("denies malformed input and malformed allow entries", () => {
    expect(runGate([`read_file=${PDF1}`], null, "{")).toBe("deny")
    expect(runGate([`read_file=${PDF1}`], { name: "read_file" })).toBe("deny")
    expect(runGate(["read_file=attachments/first.pdf"], readCall("attachments/first.pdf"))).toBe("deny")
  })

  test.skipIf(!IS_WIN)("denies drive-less root-relative paths", () => {
    expect(runGate([`read_file=${PDF1}`], readCall(PDF1.slice(2)))).toBe("deny")
    expect(runGate([`read_file=${PDF1}`], readCall(PDF1.replace(/\\/g, "/").slice(2)))).toBe("deny")
  })

  test("denies a Path ending in a separator", () => {
    expect(runGate([`read_file=${PDF1}`], readCall(`${PDF1}/`))).toBe("deny")
    expect(runGate([`read_file=${PDF1}`], readCall(`${PDF1}\\`))).toBe("deny")
  })
})

describe("Windows wrapper", () => {
  test.skipIf(!IS_WIN)("refuses a folder whose path cmd would split", async () => {
    for (const ch of [";", ",", "="]) {
      const dir = path.join(TEMP, `wrapper${ch}dir`)
      await expect(writeDefaultAgentFiles(dir, {
        instructions: "test",
        allowed: [`mcp_${MCP_SERVER}_*`],
        geminiDir: null,
      })).rejects.toThrow("invalid Windows hook wrapper path")
      expect(fs.existsSync(path.join(dir, ".agents", "hooks.json"))).toBe(false)
    }
  })

  test.skipIf(!IS_WIN)("carries a Chinese and spaced path through cmd to the gate", async () => {
    const wrapperWs = path.join(TEMP, "wrapper 中文")
    const wrapperAttachments = path.join(wrapperWs, "attachments")
    const wrapperPdf = path.join(wrapperAttachments, "文 档.pdf")
    fs.mkdirSync(wrapperAttachments, { recursive: true })
    fs.writeFileSync(wrapperPdf, "%PDF-1.4\n")

    const env = await writeDefaultAgentFiles(wrapperWs, {
      instructions: "test",
      allowed: [`read_file=${wrapperPdf}`],
      geminiDir: null,
    })
    const wrapper = path.join(wrapperWs, ".agents", "tool-gate.cmd")
    const hooks = JSON.parse(fs.readFileSync(path.join(wrapperWs, ".agents", "hooks.json"), "utf8"))
    const command = hooks["magpie-tool-gate"].PreToolUse[0].hooks[0].command

    expect(command).toBe(`"${wrapper}"`)
    expect(/^[\x00-\x7f]*$/.test(fs.readFileSync(wrapper, "utf8"))).toBe(true)

    const result = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", command], {
      input: JSON.stringify({ toolCall: { name: "read_file", args: { Path: wrapperPdf } } }),
      encoding: "utf8",
      env: { ...process.env, ...env },
      windowsHide: true,
      windowsVerbatimArguments: true,
    })
    if (result.status !== 0) throw new Error(`wrapper exited ${result.status}\n${result.stdout}\n${result.stderr}`)
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout).decision).toBe("allow")
  })
})

describe("default-agent allowed", () => {
  test("removes the hook only when allowed is explicitly null", async () => {
    const dir = path.join(TEMP, "allowed-null-ws")
    const base = { instructions: "test", geminiDir: null }
    const hooks = path.join(dir, ".agents", "hooks.json")

    await writeDefaultAgentFiles(dir, { ...base, allowed: [`mcp_${MCP_SERVER}_*`] })
    expect(fs.existsSync(hooks)).toBe(true)

    for (const allowed of [undefined, "", 0, false, {}]) {
      await expect(writeDefaultAgentFiles(dir, { ...base, allowed }))
        .rejects.toThrow("allowed must be null or an array")
      expect(fs.existsSync(hooks)).toBe(true)
    }

    await writeDefaultAgentFiles(dir, { ...base, allowed: null })
    expect(fs.existsSync(hooks)).toBe(false)
  })
})
