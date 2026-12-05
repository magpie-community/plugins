import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { applyMedia, mediaPaths } from "./media-sync.mjs"
import { draftTool, previewIndexer } from "./sd-drafts.mjs"

const model = "Seedance_2.5_draft"
const local = `xiaoyunque/${model}`
const remote = `remote-magpie/${local}`
const encode = data => Buffer.from(JSON.stringify(data)).toString("base64url")
const task = { kind: "video", thread: "thread", run: "preview", model, account: "a".repeat(24), team: "817",
  web: "https://example.invalid/private", created: 1797080001, adaptation: { stage: "draft_preview" } }
const wrap = (provider, id) => `video_${provider}.${Buffer.from(id).toString("base64url")}.1797080001.abe9050`
const job = wrap("xiaoyunque", `xyq1_${encode(task)}`)
const remoteJob = wrap("remote-magpie", job)
const video = { url: "https://example.invalid/preview.mp4", draft: true, draftTaskId: "original-draft" }
const result = { status: "succeeded", team_id: task.team, videos: [video] }
const finalId = `xyq1_${encode({ ...task, run: "final", adaptation: { stage: "draft_upgrade" } })}`

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "design-sd-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const paths = { ...mediaPaths(root, "darwin"), stash: path.join(root, "stash.json") }
  const gateway = { baseURL: "http://127.0.0.1:3425/v1", key: "local-test-only" }
  const relay = { id: "remote-magpie", preset: "remote-magpie", chat: "https://remote.invalid/v1", key: "relay-test-only" }
  fs.writeFileSync(path.join(root, "providers.json"), JSON.stringify({ providers: [relay] }))
  const state = { submissions: 0, calls: [], preview: result, final: { status: "running" }, started: { id: finalId }, refresh: 0 }
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  globalThis.fetch = async (url, init) => {
    assert.equal(init.redirect, "error")
    const { name, arguments: args } = JSON.parse(init.body).params
    const key = url === "https://remote.invalid/mcp/magpie/tools" ? relay.key : gateway.key
    assert.equal(init.headers.Authorization, `Bearer ${key}`)
    state.calls.push({ url, name, args })
    const id = args.id ?? args.source_task_id
    const decoded = JSON.parse(Buffer.from(id.slice(5), "base64url"))
    assert.equal(decoded.account, task.account)
    assert.equal(decoded.team, task.team)
    assert.equal(decoded.web, undefined)
    let data
    if (name === "magpie-xiaoyunque_generate") {
      state.submissions++
      assert.deepEqual(Object.keys(args).sort(), ["source_task_id", "video_index"])
      assert.equal(args.video_index, 0)
      assert.equal(decoded.run, task.run)
      if (state.refused) return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32601 } })
      if (state.timeout) throw new Error("connection interrupted")
      data = state.started
    } else {
      assert.equal(name, "magpie-xiaoyunque_result")
      data = decoded.run === "preview" ? state.preview : state.final
    }
    return Response.json({ result: { content: [{ text: JSON.stringify(data) }] } })
  }
  const execute = args => draftTool(() => paths, () => gateway, () => state.refresh++).execute({ route: local, ...args }, {})
  const load = async (route = local) => {
    const catalogue = [local, remote].map(ref => ({ ref, route: local, type: "video", name: "Seedance 2.5 Draft · 小云雀", images: true }))
    applyMedia(paths, gateway, catalogue)
    const entry = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json"))).models[route === local ? 0 : 1]
    const folder = path.join(paths.store, "models", entry.id)
    const source = fs.readFileSync(path.join(folder, "adapter.js"), "utf8")
    assert.doesNotMatch(source, /original-draft|private|test-only|xyq1_/)
    const adapter = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)
    const spec = JSON.parse(fs.readFileSync(path.join(folder, "spec.json")))
    const label = spec.params.find(p => p.key === "saved_draft")?.enum[1]
    const build = (params, images = []) => adapter.buildSubmit({ type: "video", model: entry.upstreamModel, images, prompt: "fixture", params })
    return { adapter, build, label, handle: label && build({ saved_draft: label }).body.params.arguments.handle }
  }
  return { execute, load, state, gateway, paths }
}

for (const route of [local, remote]) test(`saved SD preview and final stay on ${route}`, async t => {
  const { execute, load, state, paths, gateway } = fixture(t)
  const { build, adapter, label } = await load(route)
  assert.equal(label, undefined)
  assert.equal(build({ confirm_upgrade: false }).body.model, route)
  assert.throws(() => build({ confirm_upgrade: true }), /选择原样片/)
  assert.throws(() => build({ draft_task_id: "manual" }), /确认/)
  assert.equal(build({ draft_task_id: "manual", confirm_upgrade: true }).body.draft_task_id, "manual")
  const id = route === remote ? remoteJob : job
  const saving = adapter.parsePoll({ body: { status: "completed", draft_task_id: video.draftTaskId } }, { id })
  const call = adapter.buildPoll({ id: saving.taskId })
  assert.equal(call.path, `/videos/${id}/content`)
  assert.equal(call.response, "binary")
  assert.deepEqual(adapter.parsePoll({ body: { $binary: true } }, { id: saving.taskId }).outputs, [{ responseBody: true }])
  const logs = path.join(path.dirname(paths.control), "logs/gateway")
  fs.mkdirSync(logs, { recursive: true })
  const event = { stage: "custom.poll", state: "running", provider_id: "provider-magpiedesign", service_task_id: saving.taskId }
  const receipt = JSON.stringify({ msg: "[generation-diagnostic] " + JSON.stringify(event) }) + "\n"
  const fileName = path.join(logs, "gateway-2026-12-13.log")
  fs.writeFileSync(fileName, receipt.slice(0, -1))
  const index = previewIndexer(paths, () => state.refresh++)
  await index(gateway)
  assert.equal(state.refresh, 0)
  fs.appendFileSync(fileName, "\n")
  await index(gateway)
  await previewIndexer(paths, () => state.refresh++)(gateway)
  assert.equal(state.refresh, 1)
  const selected = await load(route)
  assert.match(selected.label, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d · [a-f0-9]{6}$/)
  assert.equal((await load(route === remote ? local : remote)).label, undefined)
  const params = { saved_draft: selected.label }
  const preview = selected.build(params).body.params.arguments
  assert.equal((await execute(preview)).url, video.url)
  assert.equal(state.submissions, 0)
  assert.throws(() => selected.build({ ...params, draft_task_id: "manual" }), /只能选一项/)
  assert.throws(() => selected.build(params, [{}]), /移除参考/)
  const submit = selected.build({ ...params, confirm_upgrade: true }).body.params.arguments
  await assert.rejects(execute({ ...submit, confirm: false }), /明确确认/)
  assert.equal(state.submissions, 0)
  assert.deepEqual(await execute(submit), { submitted: true })
  assert.deepEqual(await execute(submit), { submitted: true })
  assert.equal(state.submissions, 1)
  const query = { ...submit, action: "result" }
  assert.deepEqual(await execute(query), { status: "running" })
  state.final = { status: "succeeded", videos: [{ draft: false, url: "https://example.invalid/final.mp4" }] }
  assert.equal((await execute(query)).url, state.final.videos[0].url)
  assert.ok(state.calls.every(c => c.url === (route === local ? "http://127.0.0.1:3425/mcp/magpie/tools" : "https://remote.invalid/mcp/magpie/tools")))
  const folder = path.join(path.dirname(paths.state), "sd-drafts")
  const file = path.join(folder, fs.readdirSync(folder)[0], selected.handle + ".json")
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /https|test-only|prompt/)
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test("SD rejects unknown sources, mismatched previews and switched gateways", async t => {
  const { execute, load, state, gateway } = fixture(t)
  await assert.rejects(execute({ action: "save", job: remoteJob }), /来源/)
  await assert.rejects(execute({ action: "save", job: wrap("xiaoyunque", finalId) }), /原始样片/)
  assert.equal(state.calls.length, 0)
  await execute({ action: "save", job })
  const { handle } = await load()
  const submit = { action: "upgrade", handle, confirm: true }
  await assert.rejects(execute({ ...submit, route: remote }), /原样片/)
  for (const change of [{ status: "failed" }, { team_id: "0" }, { videos: [{ ...video, draft: false }] }, { videos: [{ ...video, draftTaskId: "wrong" }] }]) {
    state.preview = { ...result, ...change }
    await assert.rejects(execute(submit), /不匹配/)
  }
  gateway.key = "changed"
  assert.equal((await load()).label, undefined)
  await assert.rejects(execute(submit), /原样片/)
  assert.equal(state.submissions, 0)
})

test("concurrent SD upgrades and uncertain submissions never double charge", async t => {
  const { execute, load, state } = fixture(t)
  await execute({ action: "save", job })
  const { handle } = await load()
  const submit = { action: "upgrade", handle, confirm: true }
  state.timeout = true
  const attempts = await Promise.allSettled([execute(submit), execute(submit)])
  assert.ok(attempts.every(a => a.status === "rejected" && /禁止重复/.test(a.reason.message)))
  await execute({ action: "save", job })
  await assert.rejects(execute(submit), /禁止重复/)
  assert.equal(state.submissions, 1)
})

test("replaying both gateway logs reads each saved record once per scan", async t => {
  const { execute, load, paths, gateway, state } = fixture(t)
  await execute({ action: "save", job })
  const { adapter } = await load()
  const saving = adapter.parsePoll({ body: { status: "completed", draft_task_id: video.draftTaskId } }, { id: job })
  const logs = path.join(path.dirname(paths.control), "logs/gateway")
  fs.mkdirSync(logs, { recursive: true })
  const event = { stage: "custom.poll", state: "running", provider_id: "provider-magpiedesign", service_task_id: saving.taskId }
  const receipt = JSON.stringify({ msg: "[generation-diagnostic] " + JSON.stringify(event) }) + "\n"
  for (const day of [12, 13]) fs.writeFileSync(path.join(logs, `gateway-2026-12-${day}.log`), receipt.repeat(10))
  const original = fs.readFileSync
  let reads = 0
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (String(file).includes("sd-drafts")) reads++
    return original(file, ...args)
  })
  const index = previewIndexer(paths, () => assert.fail("already indexed"))
  await index(gateway)
  await index(gateway)
  assert.equal(reads, 1)
  assert.equal(state.calls.length, 1)
})

test("a temporarily missing relay does not consume the preview receipt", async t => {
  const { load, state, paths, gateway } = fixture(t)
  const { adapter } = await load(remote)
  const saving = adapter.parsePoll({ body: { status: "completed", draft_task_id: video.draftTaskId } }, { id: remoteJob })
  const logs = path.join(path.dirname(paths.control), "logs/gateway")
  fs.mkdirSync(logs, { recursive: true })
  const event = { stage: "custom.poll", state: "running", provider_id: "provider-magpiedesign", service_task_id: saving.taskId }
  fs.writeFileSync(path.join(logs, "gateway-2026-12-13.log"), JSON.stringify({ msg: "[generation-diagnostic] " + JSON.stringify(event) }) + "\n")
  const providers = path.join(path.dirname(paths.stash), "providers.json")
  const saved = fs.readFileSync(providers)
  fs.writeFileSync(providers, "{}")
  const index = previewIndexer(paths, () => state.refresh++)
  await index(gateway)
  assert.equal(state.calls.length, 0)
  fs.writeFileSync(providers, saved)
  await index(gateway)
  assert.ok((await load(remote)).label)
  assert.equal(state.calls.length, 1)
  assert.equal(state.submissions, 0)
})

test("only unambiguous rejection permits a new confirmation, damaged records retain reservations", async t => {
  const { execute, load, state, paths } = fixture(t)
  await execute({ action: "save", job })
  const { handle } = await load()
  const submit = { action: "upgrade", handle, confirm: true }
  state.refused = true
  await assert.rejects(execute(submit), /未提交/)
  state.refused = false
  await execute(submit)
  assert.equal(state.submissions, 2)
  const folder = path.join(path.dirname(paths.state), "sd-drafts")
  const file = path.join(folder, fs.readdirSync(folder)[0], handle + ".json")
  fs.writeFileSync(file, "{")
  assert.equal((await load()).label, undefined)
  assert.ok(fs.existsSync(`${file}.submitted`))
  fs.writeFileSync(path.join(path.dirname(paths.stash), "providers.json"), "{")
  const missing = await load(remote)
  assert.throws(() => missing.build({ draft_task_id: "manual" }), /不支持参数/)
})
