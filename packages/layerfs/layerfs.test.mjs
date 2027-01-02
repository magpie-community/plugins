// Pure-native LayerFS v2.0+ test suite for @magpie-community/tools-layerfs v2.0.0.
// Every test executes strictly against the real LayerFS v2.0+ binary inside
// isolated `/tmp/p4-test-plugin-*` Store roots and tears down 100% of mounts,
// host daemons, spill files, and temporary directories on completion.
import { afterAll, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs"
import { get as httpGet } from "node:http"
import { connect as netConnect, createServer as netServer } from "node:net"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { LayerfsTools } from "./index.mjs"
import { startOnFreePort } from "../../scripts/free-port.mjs"
import {
  BILI_LAYERFS_ROOT, BILI_ROOT_DIR, IMPORT_MAX_FILES, LayerfsBinaryNotFoundError,
  MAX_INLINE_BYTES, NativeBackend, PACKAGE_VERSION, PORTABLE_LAYERFS_ROOT,
  Plane0Violation, checkImportLimits, checkSourceDir, createBackend,
  detectLayerfsBinary, enforceOutputBudget, fromNativeBranch,
  isPathMounted, linuxHostMountUnavailableReason, parseLayerfsVersion, parseProcMountTarget,
  resolveLayerfsRoot, sanitizeLwwGitRules, stopRootDaemons, toNativeBranch, walkSourceFiles,
} from "./layerfs.mjs"

const sha = (s) => createHash("sha256").update(s).digest("hex")

const envSnapshot = { ...process.env }
const tmpDirs = []
const nativeBackends = []
const liveServices = []
const spillFiles = []

function mkTmp(prefix = "p4-test-plugin-") {
  const normalized = prefix.startsWith("p4-test-plugin-") ? prefix : `p4-test-plugin-${prefix}`
  const d = mkdtempSync(join("/tmp", normalized))
  tmpDirs.push(d)
  return d
}

process.env.LAYERFS_ROOT = mkTmp("p4-test-plugin-suite-root-")

afterAll(async () => {
  for (const s of liveServices) {
    try { await s.close() } catch { /* ignore */ }
  }
  for (const b of nativeBackends) {
    try { await b.closeAll({ discard: true, stopDaemons: true }) } catch { /* ignore */ }
  }
  for (const d of tmpDirs) {
    try { stopRootDaemons(d) } catch { /* ignore */ }
  }
  for (const f of spillFiles) rmSync(f, { force: true })
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true })
  for (const k of Object.keys(process.env)) if (!(k in envSnapshot)) delete process.env[k]
  Object.assign(process.env, envSnapshot)
}, 120_000)

function fixture() {
  const src = mkTmp("p4-test-plugin-src-")
  mkdirSync(join(src, "docs"), { recursive: true })
  writeFileSync(join(src, "README.md"), "hello layerfs\n")
  writeFileSync(join(src, "docs", "a.txt"), "A".repeat(1000))
  writeFileSync(join(src, "docs", "b.txt"), "A".repeat(1000))
  writeFileSync(join(src, "code.js"), "console.log(1)\n")
  return src
}

async function startNativeService(cfgDir, options = {}) {
  return startOnFreePort(
    async (port) => {
      const tools = await LayerfsTools({ directory: cfgDir }, { ...options, pagePort: port })
      await serviceData(`http://127.0.0.1:${port}/`, (x) => Array.isArray(x.projects), 3000)
      return tools
    },
    { taken: (error) => /never served/.test(String(error?.message ?? error)) },
  )
}

async function nativeTools(opts = { exec: true }) {
  const sandbox = mkTmp("p4-test-plugin-env-")
  const layerfsRoot = join(sandbox, "lfs-root")
  const spillDir = join(sandbox, "spill")
  const cfgDir = join(sandbox, "host-cfg")
  mkdirSync(cfgDir, { recursive: true })

  process.env.LAYERFS_ROOT = layerfsRoot
  delete process.env.LAYERFS_EXEC
  delete process.env.MAGPIE_LAYERFS_EXEC
  delete process.env.MAGPIE_LAYERFS_PAGE_PORT

  const src = fixture()
  const { port, value: { tool } } = await startNativeService(cfgDir, {
    ...opts,
    layerfsRoot,
    spillDir,
    fastIdle: true,
  })
  const cleanupBackend = await createBackend({ layerfsRoot, spillDir, fastIdle: true })
  nativeBackends.push(cleanupBackend)

  const call = (name, args, agent = "test") => tool[name].execute(
    name === "provision" && args.source === undefined ? { ...args, source: src } : args,
    { agent, abort: AbortSignal.timeout(20000) },
  )
  return {
    call,
    tool,
    sandbox,
    layerfsRoot,
    spillDir,
    cfgDir,
    src,
    port,
    url: `http://127.0.0.1:${port}/`,
    cleanup: async () => {
      await cleanupBackend.closeAll({ discard: true, stopDaemons: true })
    },
  }
}

async function serviceData(url, want, ms = 10000) {
  const deadline = Date.now() + ms
  for (;;) {
    try {
      const res = await fetch(url)
      if (res.ok) {
        const html = await res.text()
        const m = html.match(/<script type="application\/json" id="data">(.*?)<\/script>/s)
        if (m) {
          const data = JSON.parse(m[1])
          if (want(data)) return { data, html }
        }
      }
    } catch { /* service starting */ }
    if (Date.now() > deadline) throw new Error("the service never served the expected state")
    await new Promise((r) => setTimeout(r, 50))
  }
}

const get = (url, headers = {}) => new Promise((resolve, reject) => {
  const req = httpGet(url, { headers }, (res) => {
    let body = ""
    res.on("data", (c) => (body += c))
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }))
  })
  req.on("error", reject)
  req.end()
})

const rawRequest = (port, host, path = "/") => new Promise((resolve, reject) => {
  let buf = ""
  const sock = netConnect(port, "127.0.0.1", () => {
    sock.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
  })
  sock.on("data", (c) => (buf += c))
  sock.on("end", () => resolve(buf))
  sock.on("error", reject)
})

test("pure-native v2.0.0 contract: 12 tools, real LayerFS v2.0+ binary required, and LayerfsBinaryNotFoundError on missing or v1.x binary", async () => {
  expect(PACKAGE_VERSION).toBe("2.0.0")
  const detected = detectLayerfsBinary(envSnapshot)
  expect(detected).not.toBeNull()
  expect(parseLayerfsVersion(`layerfs ${detected.version}`)?.supported).toBe(true)
  expect(parseLayerfsVersion("layerfs 2.0.0")?.supported).toBe(true)
  expect(parseLayerfsVersion("layerfs 2.0.1")?.supported).toBe(true)
  expect(parseLayerfsVersion("layerfs 1.1.0")?.supported).toBe(false)
  expect(parseLayerfsVersion("layerfs 0.10.0")?.supported).toBe(false)

  const root = mkTmp("p4-test-plugin-contract-")
  const { tool } = await LayerfsTools({}, { layerfsRoot: root })
  expect(Object.keys(tool).sort()).toEqual([
    "checkpoint", "close", "exec", "file", "fork", "history",
    "merge", "provision", "publish", "resolve", "restore", "status",
  ])
  for (const [name, t] of Object.entries(tool)) {
    expect(name).toMatch(/^[A-Za-z0-9_-]{1,48}$/)
    expect(t.description.length).toBeGreaterThan(40)
    expect(typeof t.execute).toBe("function")
    expect(t.args.type).toBe("object")
  }
  expect(tool.provision.args.required).toEqual(["project", "source"])

  // Missing binary fails immediately with LayerfsBinaryNotFoundError (zero fallback)
  await expect(createBackend({ LAYERFS_BIN: "/nonexistent/layerfs", LAYERFS_ROOT: root }))
    .rejects.toBeInstanceOf(LayerfsBinaryNotFoundError)
  expect(() => new NativeBackend({ layerfsBin: "/nonexistent/layerfs", layerfsRoot: root }))
    .toThrow(LayerfsBinaryNotFoundError)

  const { tool: missingTool } = await LayerfsTools({}, { layerfsRoot: root, layerfsBin: "/nonexistent/layerfs" })
  await expect(missingTool.status.execute({}, {})).rejects.toBeInstanceOf(LayerfsBinaryNotFoundError)

  // Pre-v2.0 binary (e.g. 1.1.0) is rejected with LayerfsBinaryNotFoundError
  const legacyDir = mkTmp("p4-test-plugin-v1stub-")
  const legacyBin = join(legacyDir, "layerfs")
  writeFileSync(legacyBin, "#!/bin/sh\necho 'layerfs 1.1.0'\n")
  chmodSync(legacyBin, 0o755)
  await expect(createBackend({ LAYERFS_BIN: legacyBin, LAYERFS_ROOT: root }))
    .rejects.toBeInstanceOf(LayerfsBinaryNotFoundError)
})

test("Plane-0 physical Store separation (LAYERFS_ROOT / layerfsRoot), fail-closed Plane0Violation, bijective branch codec, and <= 4,096 B 0o600 spill", async () => {
  const bili = resolveLayerfsRoot({}, { workspacePath: join(BILI_ROOT_DIR, "echo-demo") })
  expect(bili.root).toBe(BILI_LAYERFS_ROOT)
  expect(bili.plane).toBe("bili")
  expect(bili.explicit).toBe(false)

  const portable = resolveLayerfsRoot({}, { workspacePath: "/tmp/other-project" })
  expect(portable.root).toBe(PORTABLE_LAYERFS_ROOT)
  expect(portable.plane).toBe("portable")
  expect(portable.explicit).toBe(false)

  const customOpt = resolveLayerfsRoot({}, { layerfsRoot: "/tmp/p4-test-plugin-custom-opt" })
  expect(customOpt.root).toBe("/tmp/p4-test-plugin-custom-opt")
  expect(customOpt.explicit).toBe(true)

  const customEnv = resolveLayerfsRoot({ LAYERFS_ROOT: "/tmp/p4-test-plugin-custom-env" }, {})
  expect(customEnv.root).toBe("/tmp/p4-test-plugin-custom-env")
  expect(customEnv.explicit).toBe(true)

  // Fail-closed Plane0Violation when attempting to import ~/bilibili into portable store
  const portableBackend = new NativeBackend({ layerfsRoot: PORTABLE_LAYERFS_ROOT })
  await expect(portableBackend.importProject("leak-probe", BILI_ROOT_DIR))
    .rejects.toBeInstanceOf(Plane0Violation)

  // Bijective branch codec (including uppercase Main, slashes, dots, underscores, >63 chars)
  const branchMap = {}
  const longBranch = "feat/" + "segment-".repeat(10) + "leaf"
  for (const b of ["main", "feat", "agent-2", "b--c", "feat__x", "feat/x", "Main", "a.b", "x-edge", longBranch]) {
    const enc = toNativeBranch(b, branchMap)
    expect(enc.length).toBeLessThanOrEqual(63)
    expect(enc).not.toContain("..")
    expect(fromNativeBranch(enc, branchMap)).toBe(b)
  }
  expect(toNativeBranch("feat/x")).not.toBe(toNativeBranch("feat__x"))
  expect(toNativeBranch("Main")).not.toBe(toNativeBranch("main"))
  expect(fromNativeBranch("x.main.ws")).toBeNull()
  expect(fromNativeBranch("x.tmp.m.123")).toBeNull()

  // <= 4,096 B lossless 0o600 spill
  const spillDir = mkTmp("p4-test-plugin-spill-")
  const small = { ok: true, project: "website", branch: "main" }
  expect(enforceOutputBudget(small, { spillDir })).toEqual(small)

  const big = {
    ok: true,
    project: "website",
    branch: "main",
    items: Array.from({ length: 120 }, (_, i) => ({ path: `/pkg/module_${i}.ts`, line: i + 1, text: "X".repeat(60) })),
  }
  const bounded = enforceOutputBudget(big, { maxInlineBytes: MAX_INLINE_BYTES, spillDir })
  expect(bounded.spilled).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(bounded), "utf8")).toBeLessThanOrEqual(MAX_INLINE_BYTES)
  expect(existsSync(bounded.spillPath)).toBe(true)
  spillFiles.push(bounded.spillPath)
  expect(statSync(bounded.spillPath).mode & 0o777).toBe(0o600)
  const restored = JSON.parse(readFileSync(bounded.spillPath, "utf8"))
  expect(restored.items.length).toBe(120)
})

test("source & .lww .git guards: missing source, symlinks, case-folded config/home/SSH refusal, file limits, and .lww .git protection", async () => {
  const root = mkTmp("p4-test-plugin-guards-")
  const cfg = mkTmp("p4-test-plugin-cfg-")
  writeFileSync(join(cfg, "plugin-auth.json"), JSON.stringify({ token: "secret" }))
  mkdirSync(join(cfg, "sub"))

  const linkDir = mkTmp("p4-test-plugin-links-")
  const cfgLink = join(linkDir, "cfglink")
  symlinkSync(cfg, cfgLink)

  const outer = mkTmp("p4-test-plugin-outer-")
  const inner = join(outer, "proj")
  mkdirSync(inner)
  const parentLink = join(linkDir, "parentlink")
  symlinkSync(outer, parentLink)

  expect(() => checkSourceDir(cfgLink, { configDir: cfg })).toThrow("refusing to import")
  expect(() => checkSourceDir(join(parentLink, "proj"), { configDir: outer })).toThrow("refusing to import")

  const mixed = mkTmp("p4-test-plugin-Case-")
  const lowerSpelling = join(dirname(mixed), basename(mixed).toLowerCase())
  if (lowerSpelling !== mixed) {
    expect(() => checkSourceDir(mixed, { configDir: lowerSpelling })).toThrow("refusing to import")
  }

  const big = mkTmp("p4-test-plugin-big-")
  for (let i = 0; i <= 50; i++) writeFileSync(join(big, `f${i}.txt`), "")
  const walked = walkSourceFiles(big)
  expect(() => checkImportLimits(walked.files, 50)).toThrow("over the import limit of 50")
  expect(() => checkImportLimits(walked.files, 51)).not.toThrow()
  expect(IMPORT_MAX_FILES).toBe(20000)

  // .lww .git guard unit checks
  expect(() => sanitizeLwwGitRules(".git/**\ndist/**\n", { excludeGit: false })).toThrow(".lww")
  const sanitized = sanitizeLwwGitRules(".git/**\n/.git\ndist/**\n", { excludeGit: true })
  expect(sanitized.sanitized).toBe(true)
  expect(sanitized.text).toBe("dist/**\n")

  // End-to-end refusal via LayerfsTools
  const { tool } = await LayerfsTools({ directory: cfg }, { layerfsRoot: root, fastIdle: true })
  const call = (name, args) => tool[name].execute(args, { agent: "test", abort: AbortSignal.timeout(10000) })
  await expect(call("provision", { project: "website" })).rejects.toThrow("source is required")
  await expect(call("provision", { project: "website", source: cfg })).rejects.toThrow("refusing to import")
  await expect(call("provision", { project: "website", source: join(cfg, "sub") })).rejects.toThrow("refusing to import")
  await expect(call("provision", { project: "website", source: cfgLink })).rejects.toThrow("refusing to import")
  await expect(call("provision", { project: "website", source: homedir() })).rejects.toThrow("refusing to import")
  await expect(call("provision", { project: "website", source: root })).rejects.toThrow("refusing to import")
  const st = await call("status", {})
  expect(st.projects).toEqual([])
})

test("native v2.0.1 mounted lifecycle: CAS import (.git/secrets excluded & .lww sanitized), re-provision, consecutive main checkpoints, resolve, and slash/case/multi-project isolation", async () => {
  const ctx = await nativeTools()
  try {
    // Seed source with secrets, .git, and a .lww containing a dangerous .git/** rule
    writeFileSync(join(ctx.src, ".env"), "TOKEN=x\n")
    writeFileSync(join(ctx.src, "docs", ".env.local"), "TOKEN=y\n")
    mkdirSync(join(ctx.src, ".git"))
    writeFileSync(join(ctx.src, ".git", "config"), "[core]\n")
    writeFileSync(join(ctx.src, "id_rsa"), "-----BEGIN-----\n")
    writeFileSync(join(ctx.src, "cert.pem"), "-----BEGIN-----\n")
    mkdirSync(join(ctx.src, "sub", ".ssh"), { recursive: true })
    writeFileSync(join(ctx.src, "sub", ".ssh", "known_hosts"), "host\n")
    writeFileSync(join(ctx.src, ".lww"), ".git/**\ndocs/*.gen.txt\n")

    await expect(ctx.call("provision", { project: "Bad Name" })).rejects.toThrow("project name")

    const first = await ctx.call("provision", { project: "website" }, "claude")
    expect(first.backend).toBe("native")
    expect(first.projectCreated).toBe(true)
    expect(first.gitExcluded).toBe(true)
    expect(first.lwwSanitized).toBe(true)
    expect(first.reused).toBe(false)
    expect(first.files).toBe(5) // 4 fixture files + sanitized .lww
    expect(first.importSkipped).toBe(6)
    expect(first.skippedSecrets).toEqual([".env", ".git", "cert.pem", "docs/.env.local", "id_rsa", "sub/.ssh"])
    expect(existsSync(join(first.path, ".env"))).toBe(false)
    expect(existsSync(join(first.path, ".git"))).toBe(false)
    expect(existsSync(join(first.path, "id_rsa"))).toBe(false)
    expect(readFileSync(join(first.path, ".lww"), "utf8")).toBe("docs/*.gen.txt\n")
    expect(readFileSync(join(first.path, "README.md"), "utf8")).toBe("hello layerfs\n")
    expect(statSync(first.scratchDir).mode & 0o777).toBe(0o700)
    expect(statSync(first.sqliteScratchDir).mode & 0o777).toBe(0o700)

    // Re-provision reuses the exact mounted path without re-importing
    const again = await ctx.call("provision", { project: "website" }, "claude")
    expect(again.path).toBe(first.path)
    expect(again.reused).toBe(true)
    expect(again.stale).toBe(false)

    // Resolve mounted root & file hash/size, and reject traversal
    await expect(ctx.call("resolve", { project: "website", path: "../escape" })).rejects.toThrow("stay inside")
    const resolvedRoot = await ctx.call("resolve", { project: "website" })
    expect(resolvedRoot.path).toBe(first.path)
    const resolvedFile = await ctx.call("resolve", { project: "website", path: "docs/a.txt" })
    expect(resolvedFile.path).toBe(join(first.path, "docs", "a.txt"))
    expect(resolvedFile.sha).toBe(sha("A".repeat(1000)))
    expect(resolvedFile.size).toBe(1000)

    // Two consecutive checkpoints on main advance main cleanly and record calling agent
    writeFileSync(join(first.path, "code.js"), "console.log(2)\n")
    writeFileSync(join(first.path, "new.txt"), "brand new\n")
    const cp1 = await ctx.call("checkpoint", { project: "website", message: "first main edit" }, "claude")
    expect(cp1.added).toBe(1)
    expect(cp1.modified).toBe(1)
    expect(cp1.deleted).toBe(0)
    expect(cp1.files).toBe(6)

    writeFileSync(join(first.path, "second.txt"), "second layer\n")
    const cp2 = await ctx.call("checkpoint", { project: "website", message: "second main edit" }, "codex")
    expect(cp2.added).toBe(1)
    expect(cp2.parent).toBe(cp1.commit)

    const mainHist = await ctx.call("history", { project: "website", branch: "main" })
    expect(mainHist.commits[0].commit).toBe(cp2.commit)
    expect(mainHist.commits[0].message).toBe("second main edit")
    expect(mainHist.commits[0].agent).toBe("codex")
    expect(mainHist.commits[1].agent).toBe("claude")

    // Slash branches (`feat/x` vs `feat__x`) and case-distinct `Main` vs `main`
    await ctx.call("fork", { project: "website", branch: "feat/x" })
    await ctx.call("fork", { project: "website", branch: "feat__x" })
    await ctx.call("fork", { project: "website", branch: "Main" })
    await expect(ctx.call("fork", { project: "website", branch: "feat/x" })).rejects.toThrow("already exists")

    const wsSlash = await ctx.call("provision", { project: "website", branch: "feat/x" })
    const wsUnder = await ctx.call("provision", { project: "website", branch: "feat__x" })
    const wsUpper = await ctx.call("provision", { project: "website", branch: "Main" })
    expect(new Set([first.path, wsSlash.path, wsUnder.path, wsUpper.path]).size).toBe(4)

    writeFileSync(join(wsSlash.path, "only-slash.txt"), "slash\n")
    await ctx.call("checkpoint", { project: "website", branch: "feat/x", message: "slash work" }, "claude")
    writeFileSync(join(wsUpper.path, "only-upper.txt"), "upper\n")
    await ctx.call("checkpoint", { project: "website", branch: "Main", message: "upper work" }, "claude")

    const st = await ctx.call("status", {})
    expect(st.backend).toBe("native")
    expect(st.packageVersion).toBe("2.0.0")
    expect(st.version).toMatch(/^2\./)
    expect(st.projects[0].branches).toEqual(["Main", "feat/x", "feat__x", "main"])

    // Multi-project `a` branch `b--c` vs `a--b` branch `c` isolation
    const dirA = mkTmp("p4-test-plugin-srcA-")
    writeFileSync(join(dirA, "a.txt"), "from A\n")
    const dirB = mkTmp("p4-test-plugin-srcB-")
    writeFileSync(join(dirB, "b.txt"), "from B\n")
    await ctx.call("provision", { project: "a", source: dirA, mode: "headless" })
    await ctx.call("fork", { project: "a", branch: "b--c" })
    const pa = await ctx.call("provision", { project: "a", branch: "b--c", source: dirA })
    await ctx.call("provision", { project: "a--b", source: dirB, mode: "headless" })
    await ctx.call("fork", { project: "a--b", branch: "c" })
    const pb = await ctx.call("provision", { project: "a--b", branch: "c", source: dirB })
    expect(pa.path).not.toBe(pb.path)
    expect(readFileSync(join(pa.path, "a.txt"), "utf8")).toBe("from A\n")
    expect(readFileSync(join(pb.path, "b.txt"), "utf8")).toBe("from B\n")
  } finally {
    await ctx.cleanup()
  }
}, 60000)

test("native v2.0.1 headless file ops + spill, #1749 dirty-overlay guard, #1590 nested-unit refusal, publish guard/--force, .git-preserving restore, and cooperative close/compact", async () => {
  const ctx = await nativeTools()
  try {
    const repo = mkTmp("p4-test-plugin-gitrepo-")
    mkdirSync(join(repo, ".git"), { recursive: true })
    writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n")
    mkdirSync(join(repo, "src"), { recursive: true })
    writeFileSync(join(repo, "README.md"), "native layerfs v2\n")
    writeFileSync(join(repo, "src", "app.ts"), "export const VERSION = 1;\nexport const SHARED = 'base';\n")

    // Headless initial provision (zero kernel mount!)
    const headlessMain = await ctx.call("provision", { project: "webapp", source: repo, mode: "headless" }, "claude")
    expect(headlessMain.mode).toBe("headless")
    expect(headlessMain.path).toBeNull()
    expect(headlessMain.projectCreated).toBe(true)
    expect(headlessMain.gitExcluded).toBe(true)

    // Fork `feat/api`, `peer`, and `stale-feat` with 0 copied bytes
    const fApi = await ctx.call("fork", { project: "webapp", branch: "feat/api" }, "codex")
    expect(fApi.copiedBytes).toBe(0)
    await ctx.call("fork", { project: "webapp", branch: "peer" }, "agy")
    await ctx.call("fork", { project: "webapp", branch: "stale-feat" }, "codex")

    // Writing a .lww rule targeting .git headlessly is refused fail-closed
    await expect(ctx.call("file", {
      op: "write",
      project: "webapp",
      branch: "feat/api",
      path: "/.lww",
      content: ".git/**\n",
    })).rejects.toThrow(".lww")

    // Headless Store ops on `feat/api`: stat, read, apply, glob, grep, diff, and >4KB spill
    const statOut = await ctx.call("file", { op: "stat", project: "webapp", branch: "feat/api", path: "/README.md" })
    expect(statOut.size).toBe(18)

    const readOut = await ctx.call("file", { op: "read", project: "webapp", branch: "feat/api", path: "/README.md" })
    expect(readOut.text).toBe("native layerfs v2\n")

    await ctx.call("file", {
      op: "apply",
      project: "webapp",
      branch: "feat/api",
      changes: [
        { op: "edit", path: "/src/app.ts", old_string: "VERSION = 1", new_string: "VERSION = 2" },
        { op: "write", path: "/src/api.ts", content: "export const endpoint = '/v2/health';\n" + "// pad\n".repeat(900) },
      ],
      message: "headless batch on feat/api",
    }, "codex")

    const globOut = await ctx.call("file", { op: "glob", project: "webapp", branch: "feat/api", pattern: "**/*.ts" })
    expect(globOut.items.map((i) => i.path).sort()).toEqual(["/src/api.ts", "/src/app.ts"])

    const grepOut = await ctx.call("file", { op: "grep", project: "webapp", branch: "feat/api", pattern: "/v2/health", fixed: true })
    expect(grepOut.items.length).toBe(1)
    expect(grepOut.items[0].path).toBe("/src/api.ts")

    const diffOut = await ctx.call("file", { op: "diff", project: "webapp", branch: "feat/api", from: "main" })
    expect(diffOut.items.filter((i) => i.type === "file").map((i) => i.path).sort()).toEqual(["/src/api.ts", "/src/app.ts"])

    const bigRead = await ctx.call("file", { op: "read", project: "webapp", branch: "feat/api", path: "/src/api.ts" })
    expect(bigRead.spilled).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(bigRead), "utf8")).toBeLessThanOrEqual(MAX_INLINE_BYTES)
    expect(existsSync(bigRead.spillPath)).toBe(true)
    spillFiles.push(bigRead.spillPath)

    // Mount `peer`, write an uncommitted file, and verify #1749 dirty-overlay guard + #1590 nested-unit refusal
    const wsPeer = await ctx.call("provision", { project: "webapp", branch: "peer", source: repo }, "agy")
    writeFileSync(join(wsPeer.path, "uncommitted_local.txt"), "MUST_SURVIVE_1749\n")

    await expect(ctx.call("merge", { project: "webapp", branch: "peer", from: "feat/api" }))
      .rejects.toThrow("#1749")
    expect(readFileSync(join(wsPeer.path, "uncommitted_local.txt"), "utf8")).toBe("MUST_SURVIVE_1749\n")

    await expect(ctx.call("merge", {
      project: "webapp",
      branch: "peer",
      from: "feat/api",
      autoCommitDirty: true,
      units: ["/src/api.ts", "/src"],
    })).rejects.toThrow("#1590")

    const merged = await ctx.call("merge", {
      project: "webapp",
      branch: "peer",
      from: "feat/api",
      autoCommitDirty: true,
      message: "safe 3-way merge",
    }, "agy")
    expect(merged.commit).toBeTruthy()
    // Post-merge NFSv3 remount makes both local and merged files immediately readable on disk
    expect(readFileSync(join(wsPeer.path, "uncommitted_local.txt"), "utf8")).toBe("MUST_SURVIVE_1749\n")
    expect(readFileSync(join(wsPeer.path, "src", "api.ts"), "utf8")).toContain("/v2/health")
    expect(readFileSync(join(wsPeer.path, "src", "app.ts"), "utf8")).toContain("VERSION = 2")

    // Publish `peer` -> `main` as Layer 1; re-publish is idempotent
    const pub1 = await ctx.call("publish", { project: "webapp", branch: "peer" }, "agy")
    expect(pub1.layer).toBe(1)
    expect(pub1.overwrote).toBe(false)
    const pubAgain = await ctx.call("publish", { project: "webapp", branch: "peer" }, "agy")
    expect(pubAgain.alreadyPublished).toBe(true)

    // Restore published `main` into existing Git working tree while strictly preserving `.git`
    await expect(ctx.call("restore", { project: "webapp", destination: repo })).rejects.toThrow("not empty")
    const restored = await ctx.call("restore", { project: "webapp", destination: repo, branch: "main", overwrite: true })
    expect(restored.gitPreserved).toBe(true)
    expect(readFileSync(join(repo, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main\n")
    expect(readFileSync(join(repo, "uncommitted_local.txt"), "utf8")).toBe("MUST_SURVIVE_1749\n")
    expect(readFileSync(join(repo, "src", "api.ts"), "utf8")).toContain("/v2/health")

    // Stale branch `stale-feat` forked before `main` moved is refused unless `force: true`
    await ctx.call("file", {
      op: "write",
      project: "webapp",
      branch: "stale-feat",
      path: "/stale.txt",
      content: "stale branch edit\n",
      message: "stale edit",
    }, "codex")
    await expect(ctx.call("publish", { project: "webapp", branch: "stale-feat" })).rejects.toThrow("main has moved")
    await expect(ctx.call("publish", { project: "webapp", branch: "main" })).rejects.toThrow("other than main")

    const forced = await ctx.call("publish", { project: "webapp", branch: "stale-feat", force: true }, "codex")
    expect(forced.overwrote).toBe(true)
    expect(forced.previousMain).toBe(pub1.commit)

    // Dirty close refuses without commit/discard; close with discard + compact unmounts cleanly
    writeFileSync(join(wsPeer.path, "drop_me.txt"), "ephemeral\n")
    await expect(ctx.call("close", { project: "webapp", branch: "peer" })).rejects.toThrow("uncommitted")
    const closed = await ctx.call("close", { project: "webapp", branch: "peer", discard: true, compact: true })
    expect(closed.closed).toBe(true)
    expect(closed.stillMounted).toBe(false)
    expect(closed.compact.store).toBe("local")
  } finally {
    await ctx.cleanup()
  }
}, 60000)

test("native v2.0.1 exec: disabled by default, native-APFS SQLITE_SCRATCH_DIR WAL safety, closed stdin, background child reaping, and timeout kill", async () => {
  const off = await nativeTools({})
  try {
    await off.call("provision", { project: "website" })
    await expect(off.call("exec", { project: "website", command: "echo hi > hi.txt" }))
      .rejects.toThrow("disabled by default")
    const hist = await off.call("history", { project: "website" })
    expect(hist.commits.length).toBe(1)

    process.env.LAYERFS_EXEC = "1"
    try {
      const enabledByEnv = await off.call("exec", { project: "website", command: "echo hi > hi.txt" })
      expect(enabledByEnv.exitCode).toBe(0)
      expect(enabledByEnv.changed).toBe(true)
    } finally {
      delete process.env.LAYERFS_EXEC
    }
  } finally {
    await off.cleanup()
  }

  const ctx = await nativeTools({ exec: true })
  try {
    const ws = await ctx.call("provision", { project: "website" })

    // Verify off-mount native-APFS TMPDIR, XDG_CACHE_HOME & SQLITE_SCRATCH_DIR (including real SQLite WAL DB!)
    const scratchCheck = await ctx.call("exec", {
      project: "website",
      command: [
        'echo "TMP=$TMPDIR"',
        'echo scratch > "$TMPDIR/probe.txt"',
        'echo cache > "$XDG_CACHE_HOME/probe.txt"',
        'python3 -c "import os, sqlite3; p=os.path.join(os.environ[\'SQLITE_SCRATCH_DIR\'], \'wal.db\'); c=sqlite3.connect(p); assert c.execute(\'PRAGMA journal_mode=WAL\').fetchone()[0].lower()==\'wal\'; c.execute(\'CREATE TABLE t(x INT)\'); c.commit(); c.close()"',
      ].join(" && "),
    })
    expect(scratchCheck.exitCode).toBe(0)
    expect(scratchCheck.stdout).toContain(`TMP=${join(ws.scratchDir, ".tmp")}`)
    expect(scratchCheck.changed).toBe(false)
    expect(scratchCheck.commit).toBeNull()
    expect(existsSync(join(ws.sqliteScratchDir, "wal.db"))).toBe(true)

    // Failing command still checkpoints workspace edits
    const failed = await ctx.call("exec", { project: "website", command: "echo x > partial.txt; exit 3" })
    expect(failed.exitCode).toBe(3)
    expect(failed.changed).toBe(true)
    expect(failed.commit).toBeTruthy()

    // Closed stdin returns immediately
    const t0 = Date.now()
    const catRes = await ctx.call("exec", { project: "website", command: "cat", timeoutMs: 5000 })
    expect(catRes.exitCode).toBe(0)
    expect(Date.now() - t0).toBeLessThan(3000)

    // Background child does not hold call open, and timeout kills process group
    const t1 = Date.now()
    const bg = await ctx.call("exec", { project: "website", command: "sleep 6 & echo started", timeoutMs: 1000 })
    expect(bg.stdout).toContain("started")
    expect(Date.now() - t1).toBeLessThan(4000)

    const t2 = Date.now()
    const timed = await ctx.call("exec", { project: "website", command: "sleep 30", timeoutMs: 1000 })
    expect(timed.timedOut).toBe(true)
    expect(Date.now() - t2).toBeLessThan(4000)
  } finally {
    await ctx.cleanup()
  }
}, 60000)

test("native v2.0.1 trajectory HTTP page-service: zero-write empty state, CSP frame-ancestors, #1228 forward, Origin/Host/route hardening, XSS </script> escaping, per-agent events, and read-only page/ dir", async () => {
  const pageDir = join(import.meta.dir, "page")
  const pageFilesBefore = readdirSync(pageDir).sort()
  const expectedCsp = `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`

  // (a) Absent or uninitialized LAYERFS_ROOT answers empty state (so frames never hang) while writing zero files/dirs on disk
  const emptyRoot = mkTmp("p4-test-plugin-empty-")
  rmSync(emptyRoot, { recursive: true, force: true })
  const emptyCfg = mkTmp("p4-test-plugin-cfg-")
  const { port: emptyPort } = await startNativeService(emptyCfg, { layerfsRoot: emptyRoot, fastIdle: true })
  const emptyAns = await serviceData(`http://127.0.0.1:${emptyPort}/`, (x) => Array.isArray(x.projects))
  expect(emptyAns.data.projects).toEqual([])
  expect(emptyAns.html).toContain('id="empty"')
  expect(existsSync(emptyRoot)).toBe(false)

  mkdirSync(emptyRoot, { recursive: true })
  writeFileSync(join(emptyRoot, "unrelated.txt"), "x")
  expect((await serviceData(`http://127.0.0.1:${emptyPort}/`, (x) => Array.isArray(x.projects))).data.projects).toEqual([])
  expect(existsSync(join(emptyRoot, "home"))).toBe(false)

  // (b) Live native project serves trajectory HTML with full security headers, #1228 forward params, XSS escaping, and per-agent events
  const ctx = await nativeTools()
  try {
    const evil = "x</script><script>alert(1)</script>y"
    const ws = await ctx.call("provision", { project: "website" }, "claude")
    writeFileSync(join(ws.path, "xss.txt"), "payload\n")
    await ctx.call("checkpoint", { project: "website", message: evil }, "claude")

    await ctx.call("fork", { project: "website", branch: "codex-feat", from: "main" }, "codex")
    await ctx.call("file", {
      op: "write",
      project: "website",
      branch: "codex-feat",
      path: "/codex.js",
      content: "export const ok = true;\n",
      message: "codex headless commit",
    }, "codex")

    const { data, html } = await serviceData(
      ctx.url,
      (d) =>
        d.backend === "native" &&
        (d.projects.find((p) => p.name === "website")?.branches.find((b) => b.name === "main")?.commits ?? [])
          .some((c) => c.message === evil) &&
        (d.events ?? []).some((e) => e.kind === "file_write" && e.branch === "codex-feat"),
    )

    expect(html).toContain('id="graph"')
    expect(html).not.toContain("</script><script>alert(1)")
    const mainCommits = data.projects.find((p) => p.name === "website").branches.find((b) => b.name === "main").commits
    expect(mainCommits.find((c) => c.message === evil)?.agent).toBe("claude")

    const res = await fetch(ctx.url)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/html")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("content-security-policy")).toBe(expectedCsp)
    expect(res.headers.get("cache-control")).toContain("no-store")
    expect(res.headers.get("access-control-allow-origin")).toBeNull()

    // #1228: forwarded page request with Host 127.0.0.1:<port>, no Origin, lang/theme/wall query
    const forwarded = await rawRequest(ctx.port, `127.0.0.1:${ctx.port}`, "/?lang=zh&theme=dark&wall=1")
    expect(forwarded).toMatch(/^HTTP\/1\.1 200/)
    expect(forwarded).toContain('<html lang="zh" data-theme="dark" data-magpie-wall>')
    expect(forwarded).toContain('id="graph"')

    // Cross-origin, DNS-rebinding Host, and non-root asset probes are all refused
    for (const origin of ["null", "https://evil.example"]) {
      const r = await get(ctx.url, { origin })
      expect(r.status).toBe(403)
      expect(r.headers["access-control-allow-origin"]).toBeUndefined()
    }
    expect(await rawRequest(ctx.port, `evil.example:${ctx.port}`)).toMatch(/^HTTP\/1\.1 403/)
    expect(await rawRequest(ctx.port, `localhost:${ctx.port}`)).toMatch(/^HTTP\/1\.1 200/)
    for (const p of ["trajectory-live.js", "app.js", "view.js", "style.css", "trajectory.html"]) {
      expect((await get(`${ctx.url}${p}`)).status).toBe(404)
    }

    // A fresh LayerfsTools instance on the same initialized LAYERFS_ROOT serves existing projects immediately
    const { port: secondPort } = await startNativeService(ctx.cfgDir, { layerfsRoot: ctx.layerfsRoot, fastIdle: true })
    const second = await serviceData(`http://127.0.0.1:${secondPort}/`, (d) => d.projects.some((p) => p.name === "website"))
    expect(second.data.backend).toBe("native")

    // And provisioning on emptyRoot makes the original empty-store service serve the new project on reload
    const { value: { tool: emptyTool } } = await startNativeService(emptyCfg, { layerfsRoot: emptyRoot, fastIdle: true })
    const emptyCleanup = await createBackend({ layerfsRoot: emptyRoot, fastIdle: true })
    nativeBackends.push(emptyCleanup)
    await emptyTool.provision.execute(
      { project: "firstproj", source: ctx.src, mode: "headless" },
      { agent: "test", abort: AbortSignal.timeout(20000) },
    )
    const promoted = await serviceData(`http://127.0.0.1:${emptyPort}/`, (d) => d.projects.some((p) => p.name === "firstproj"))
    expect(promoted.data.backend).toBe("native")

    // Package's page/ folder was never written to, linked, or mutated
    expect(readdirSync(pageDir).sort()).toEqual(pageFilesBefore)
    expect(lstatSync(pageDir).isSymbolicLink()).toBe(false)
    expect(lstatSync(pageDir).isDirectory()).toBe(true)
  } finally {
    await ctx.cleanup()
  }
}, 60000)

test("Linux & unprivileged Docker container parity: /proc/mounts parsing and graceful headless fallback lifecycle (provision -> checkpoint -> fork -> file -> merge -> close)", async () => {
  // 1. /proc/mounts mountpoint parser handles plain paths and octal-escaped spaces (\040)
  const sampleProcMounts = [
    "overlay / overlay rw,relatime 0 0",
    "127.0.0.1:/ /tmp/lfs\\040mount/ws nfs rw,nodev,nosuid 0 0",
    "layerfs /var/lib/layerfs/mounts/proj/main fuse.layerfs rw 0 0",
  ].join("\n")
  expect(parseProcMountTarget("/tmp/lfs\\040mount/ws")).toBe("/tmp/lfs mount/ws")
  expect(isPathMounted("/tmp/lfs mount/ws", { procMountsText: sampleProcMounts })).toBe(true)
  expect(isPathMounted("/var/lib/layerfs/mounts/proj/main", { procMountsText: sampleProcMounts })).toBe(true)
  expect(isPathMounted("/var/lib/layerfs/mounts/proj/other", { procMountsText: sampleProcMounts })).toBe(false)

  // 2. When OS mounts are unavailable (e.g. Docker cap_drop: [ALL], no /dev/fuse, or uid=0 --host refusal):
  //    - explicit mode: "mounted" fails fast with the real mount error
  //    - omitted mode (default) falls back cleanly to headless with mountFallbackReason, and supports full checkpoint -> fork -> file -> merge -> close
  const root = mkTmp("p4-test-plugin-container-")
  const src = fixture()
  const b = await createBackend({ layerfsRoot: root, fastIdle: true })
  nativeBackends.push(b)

  await expect(
    b.provision("containerapp", "main", src, "cloud-agent", {
      mode: "mounted",
      modeExplicit: true,
      _forceMountUnavailable: "fusermount3: /dev/fuse not permitted (cap_drop ALL)",
    }),
  ).rejects.toThrow("fusermount3")

  const prov = await b.provision("containerapp", "main", src, "cloud-agent", {
    mode: "mounted",
    modeExplicit: false,
    _forceMountUnavailable: "fusermount3: /dev/fuse not permitted (cap_drop ALL)",
  })
  expect(prov.path).toBeNull()
  expect(prov.mode).toBe("headless")
  expect(prov.mountFallbackReason).toContain("fusermount3")

  const cpHeadless = await b.checkpoint("containerapp", "main", "noop headless checkpoint", "cloud-agent")
  expect(cpHeadless.mode).toBe("headless")
  expect(cpHeadless.unchanged).toBe(true)
  expect(cpHeadless.commit).toBe(prov.commit)

  const forked = await b.fork("containerapp", "worker-1", "main", "cloud-agent")
  expect(forked.copiedBytes).toBe(0)
  const written = await b.fileOp("write", {
    project: "containerapp",
    branch: "worker-1",
    path: "/container.txt",
    content: "cloud headless ok\n",
    message: "headless write in container",
    agent: "cloud-agent",
  })
  expect(written.commit).toBeTruthy()
  const merged = await b.merge("containerapp", "main", "worker-1", { message: "merge worker-1", agent: "cloud-agent" })
  expect(merged.outcome).toBe("merged")
  const readMain = await b.fileOp("read", { project: "containerapp", branch: "main", path: "/container.txt" })
  expect(readMain.text).toBe("cloud headless ok\n")
  const closed = await b.closeWorkspace("containerapp", "main", { compact: true, agent: "cloud-agent" })
  expect(closed.alreadyClosed).toBe(true)
  expect(closed.compact.store).toBe("local")

  // 3. Linux preflight detector returns exact headless fallback reason before spawning any mount/daemon
  const fakeBinDir = mkTmp("p4-test-plugin-fusebin-")
  expect(linuxHostMountUnavailableReason({ platform: "darwin", uid: 0, hasDevFuse: false, pathEnv: "" })).toBe("")
  expect(linuxHostMountUnavailableReason({ platform: "linux", uid: 0, hasDevFuse: true, pathEnv: fakeBinDir })).toContain("uid=0")
  expect(linuxHostMountUnavailableReason({ platform: "linux", uid: 1000, hasDevFuse: false, pathEnv: fakeBinDir })).toContain("/dev/fuse")
  expect(linuxHostMountUnavailableReason({ platform: "linux", uid: 1000, hasDevFuse: true, pathEnv: fakeBinDir })).toContain("fusermount")
  writeFileSync(join(fakeBinDir, "fusermount3"), "#!/bin/sh\nexit 0\n")
  chmodSync(join(fakeBinDir, "fusermount3"), 0o755)
  expect(linuxHostMountUnavailableReason({ platform: "linux", uid: 1000, hasDevFuse: true, pathEnv: fakeBinDir })).toBe("")

  // 4. Non-/tmp-idle regression (LAYERFS_TEST_HOST_IDLE_MS=60000, fastIdle: false):
  //    lingering layerfs-daemon holding store.sqlite-wal open after unmount is drained cleanly by close(..., { compact: true })
  //    with zero "Store sidecar remains after seal" conflict!
  const longIdleRoot = mkTmp("p4-test-plugin-longidle-")
  const longIdleBackend = new NativeBackend(
    { layerfsRoot: longIdleRoot, fastIdle: false },
    { ...process.env, LAYERFS_ROOT: longIdleRoot, LAYERFS_TEST_HOST_IDLE_MS: "60000", LAYERFS_TEST_HOST_WORKER_IDLE_MS: "60000" },
  )
  nativeBackends.push(longIdleBackend)
  const mountedWs = await longIdleBackend.provision("longidleproj", "main", src, "cloud-agent", { mode: "mounted", modeExplicit: true })
  expect(mountedWs.path).toBeTruthy()
  writeFileSync(join(mountedWs.path, "dirty.txt"), "wal-holder\n")
  await longIdleBackend.checkpoint("longidleproj", "main", "commit before compact", "cloud-agent")
  await longIdleBackend.fork("longidleproj", "feat-verify", "main", "cloud-agent")
  await longIdleBackend.fileOp("write", {
    project: "longidleproj",
    branch: "feat-verify",
    path: "/feat.txt",
    content: "verify compact after seal\n",
    message: "feat write",
    agent: "cloud-agent",
  })
  await longIdleBackend.merge("longidleproj", "main", "feat-verify", { message: "merge feat-verify", agent: "cloud-agent" })
  // Close main mount first (leaving 60s-idle daemon alive with 0 open workspaces!), then run headless close(compact: true) on feat-verify
  const closedMain = await longIdleBackend.closeWorkspace("longidleproj", "main", { discard: true, compact: false, agent: "cloud-agent" })
  expect(closedMain.closed).toBe(true)
  const closedFeatCompact = await longIdleBackend.closeWorkspace("longidleproj", "feat-verify", { compact: true, agent: "cloud-agent" })
  expect(closedFeatCompact.alreadyClosed).toBe(true)
  expect(closedFeatCompact.compact.store).toBe("local")
  expect(typeof closedFeatCompact.compact.outcome).toBe("string")
}, 45000)
