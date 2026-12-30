// What these tools put in front of the model goes on to whatever vendor
// the agent uses (#358): the tool list (descriptions and argument schemas)
// and the errors a call answers name neither magpie nor its settings.
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { LayerfsTools } from "./index.mjs"
import { BILI_ROOT_DIR, NativeBackend, PORTABLE_LAYERFS_ROOT, createBackend, detectLayerfsBinary } from "./layerfs.mjs"

const envSnapshot = { ...process.env }
const dirs = []
const mk = (p) => { const d = mkdtempSync(join("/tmp", p)); dirs.push(d); return d }
process.env.LAYERFS_ROOT = mk("p4-test-plugin-novendor-suite-")

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  for (const k of Object.keys(process.env)) if (!(k in envSnapshot)) delete process.env[k]
  Object.assign(process.env, envSnapshot)
}, 120_000)

const named = (s) => /magpie/i.test(String(s))
const message = async (p) => { try { await p; return "" } catch (e) { return String(e?.message ?? e) } }

test("no tool description or argument names magpie", async () => {
  const { tool } = await LayerfsTools({}, { layerfsRoot: mk("p4-test-plugin-novendor-tools-") })
  const sent = Object.entries(tool).map(([name, t]) => ({ name, description: t.description, args: t.args }))
  expect(sent.length).toBe(12)
  expect(named(JSON.stringify(sent))).toBe(false)
})

test("the errors a call answers name neither magpie nor its settings", async () => {
  const root = mk("p4-test-plugin-novendor-root-")
  const cfg = mk("p4-test-plugin-novendor-cfg-")
  delete process.env.LAYERFS_EXEC
  delete process.env.MAGPIE_LAYERFS_EXEC
  const { tool } = await LayerfsTools({ directory: cfg }, { layerfsRoot: root, exec: false })
  const call = (name, args) => tool[name].execute(args, { agent: "test", abort: AbortSignal.timeout(5000) })

  const detected = detectLayerfsBinary(envSnapshot)
  const planeProbe = new NativeBackend({ layerfsRoot: PORTABLE_LAYERFS_ROOT, _detected: detected || { binPath: "/bin/true", version: "2.0.1" } })

  const errors = [
    await message(call("exec", { project: "website", command: "true" })),
    await message(call("provision", { project: "website", source: cfg })),
    await message(createBackend({ LAYERFS_BIN: "/nonexistent/layerfs", LAYERFS_ROOT: root })),
    await message(planeProbe.importProject("leak-probe", BILI_ROOT_DIR)),
  ]
  for (const e of errors) {
    expect(e).not.toBe("")
    expect(named(e)).toBe(false)
  }
})
