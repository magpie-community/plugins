import fs from "node:fs"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"

const model = "Seedance_2.5_draft"
const local = `xiaoyunque/${model}`
const remote = `remote-magpie/${local}`
const prefix = path.basename(path.dirname(fileURLToPath(import.meta.url))).replace(/^agent-/, "").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 24)
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const read = file => JSON.parse(fs.readFileSync(file, "utf8"))

function source(paths, gateway, route) {
  if (!gateway || ![local, remote].includes(route)) throw new Error("请连接原样片的 Magpie 来源。")
  let { baseURL, key } = gateway
  if (route === remote) {
    const config = path.join(path.dirname(paths.stash), "providers.json")
    let providers
    try { providers = read(config)?.providers }
    catch (error) {
      if (error.code === "ENOENT" || error instanceof SyntaxError) return
      throw error
    }
    const relay = Array.isArray(providers) && providers.find(p => p?.id === "remote-magpie" && !p.off)
    if (!relay?.chat || !relay.key || relay.preset !== "remote-magpie") return
    baseURL = relay.chat
    key = relay.key
  }
  if (!URL.canParse(baseURL)) return
  const url = new URL(baseURL)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash || !/\/v1\/?$/.test(url.pathname)) return
  const scope = hash([gateway.baseURL, gateway.key, route, baseURL, key])
  return { scope, key, url: baseURL.replace(/\/v1\/?$/, "/mcp/magpie/tools"),
    folder: path.join(path.dirname(paths.state), "sd-drafts", scope) }
}

function previewRecords(origin) {
  const records = []
  if (!fs.existsSync(origin.folder)) return records
  for (const name of fs.readdirSync(origin.folder)) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
    try {
      const record = read(path.join(origin.folder, name))
      if (record?.handle + ".json" !== name || !Number.isSafeInteger(record.created) ||
          typeof record.label !== "string" || typeof record.source !== "string" ||
          typeof record.draftId !== "string" || !record.draftId) throw new SyntaxError()
      const task = decodeTask(record.source)
      if (record.handle !== hash([origin.scope, task.account, task.team, record.draftId])) throw new SyntaxError()
      records.push(record)
    } catch (error) {
      if (error.code && error.code !== "ENOENT") throw error
      console.error("[minimax-design] Skipped a damaged SD preview record. Its reservation was retained.")
    }
  }
  return records
}

// The catalogue carries opaque handles only. Source task IDs contain account and team information.
export function draftControls(paths, gateway, route, capability) {
  if (!capability.params.some(p => p.key === "draft_task_id")) return capability
  const { draft, ...base } = capability
  if (draft) capability = { ...base, params: base.params.filter(p => !["saved_draft", "confirm_upgrade"].includes(p.key)) }
  const origin = [local, remote].includes(route) && source(paths, gateway, route)
  if (!origin) return { ...capability, params: capability.params.filter(p => p.key !== "draft_task_id") }
  const records = previewRecords(origin).sort((a, b) => b.created - a.created)
  const choices = Object.fromEntries(records.slice(0, 20).map(record => [record.label, record.handle]))
  const params = capability.params.map(p => p.key === "draft_task_id" ? { ...p,
    title: "手填原样片 ID（另计费）", description: "使用样片列表时留空。手填 ID 由网关直接提交，请自行核对账号和团队，每次提交都可能计费。" } : p)
  if (records.length) params.push({ key: "saved_draft", title: "选择原样片（本地时间）", type: "string",
    enum: ["自动", ...Object.keys(choices)], default: "自动", description: "自动表示新建样片。选择原样片时默认仅重看，确认升级将沿用原账号和团队。" })
  params.push({ key: "confirm_upgrade", title: "已预览，确认升级 1080p（另计费）", type: "boolean", default: false,
    description: "仅在用户预览并明确确认另行计费后开启。从列表选择已升级的样片会查询原正片。" })
  return { ...capability, params, draft: { route, scope: origin.scope, choices, tool: `${prefix}_sd_draft`,
    url: gateway.baseURL.replace(/\/v1\/?$/, "/mcp/magpie/tools") } }
}

function decodeTask(id) {
  if (!/^xyq1_[\w-]+$/.test(id)) throw new Error("小云雀任务标识无效。")
  const task = JSON.parse(Buffer.from(id.slice(5), "base64url"))
  if (task.kind !== "video" || task.model !== model || !/^[a-f0-9]{24}$/.test(task.account) || !/^\d+$/.test(task.team) ||
      !task.thread || !task.run || !Number.isSafeInteger(task.created)) throw new Error("原任务信息不完整。")
  return task
}

function originalTask(route, job) {
  // Magpie wraps a plugin task once for each gateway hop.
  for (const provider of route.split("/").slice(0, -1)) {
    const parts = job.split(".")
    if (parts.length !== 4 || parts[0] !== `video_${provider}` || !/^[\w-]+$/.test(parts[1])) throw new Error("样片来源不匹配。")
    job = Buffer.from(parts[1], "base64url").toString()
  }
  const task = decodeTask(job)
  if (task.adaptation?.stage !== "draft_preview") throw new Error("只能记录原始样片。")
  return task
}

function taskId({ kind, model, thread, run, team, account, created }) {
  return `xyq1_${Buffer.from(JSON.stringify({ kind, model, thread, run, team, account, created })).toString("base64url")}`
}

async function xyq(origin, action, args, signal) {
  const response = await fetch(origin.url, { method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${origin.key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: `magpie-xiaoyunque_${action}`, arguments: args } }) })
  if (!response.ok) throw new Error(`小云雀任务请求失败（HTTP ${response.status}）。`)
  const { result, error, id } = await response.json()
  if (id === 1 && !result && error?.code === -32601) {
    throw Object.assign(new Error("小云雀工具不存在，未提交升级。请恢复工具后重新确认。"), { notAccepted: true })
  }
  if (!result || result.isError) throw new Error("请检查原小云雀账号、团队、积分和插件工具权限。")
  return JSON.parse(result.content[0].text)
}

function write(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally { fs.rmSync(tmp, { force: true }) }
}

async function savePreview(origin, task, signal) {
  const { folder } = origin
  const id = taskId(task)
  const preview = await xyq(origin, "result", { id }, signal)
  const video = preview.videos?.[0]
  if (preview.status !== "succeeded" || video?.draft === false || !video?.draftTaskId || preview.team_id !== task.team) {
    throw new Error("原任务未返回可升级的样片。")
  }
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const key = hash([origin.scope, task.account, task.team, video.draftTaskId])
  const file = path.join(folder, `${key}.json`)
  if (!fs.existsSync(file)) {
    const date = new Date(task.created * 1000)
    const time = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace("T", " ")
    write(file, { source: id, draftId: video.draftTaskId, created: task.created, handle: key,
      label: `${time} · ${key.slice(0, 6)}` })
  }
}

// Design records a changed polling ID in its generation diagnostics. Watch only completed
// previews marked by this adapter. A missing log or failed lookup cannot block /content.
export function previewIndexer(paths, refresh) {
  const offsets = new Map()
  let scopes = new Set()
  const queue = new Map()
  const logs = path.join(path.dirname(paths.control), "logs/gateway")
  return async (gateway) => {
    if (!gateway || !fs.existsSync(logs)) return
    const origins = new Map()
    for (const route of [local, remote]) {
      const origin = source(paths, gateway, route)
      if (origin) origins.set(origin.scope, { origin, route })
    }
    // A restored source may have receipts before the current log cursor.
    if ([...origins.keys()].some(scope => !scopes.has(scope))) offsets.clear()
    scopes = new Set(origins.keys())
    for (const name of fs.readdirSync(logs).filter(n => /^gateway-\d{4}-\d{2}-\d{2}\.log$/.test(n)).sort().slice(-2)) {
      const file = path.join(logs, name)
      const { size, ino } = fs.statSync(file)
      const cursor = offsets.get(name)
      const start = cursor?.ino === ino && cursor.offset <= size ? cursor.offset : 0
      if (start === size) continue
      const buffer = Buffer.alloc(Math.min(size - start, 1024 * 1024))
      const fd = fs.openSync(file, "r")
      let length
      try { length = fs.readSync(fd, buffer, 0, buffer.length, start) }
      finally { fs.closeSync(fd) }
      const end = buffer.subarray(0, length).lastIndexOf(10) + 1
      offsets.set(name, { ino, offset: start + (end || (length === 1024 * 1024 ? length : 0)) })
      if (!buffer.includes("sd-save:")) continue
      for (const line of buffer.toString("utf8", 0, end).split("\n")) {
        if (!line.includes("sd-save:") || !line.includes("custom.poll")) continue
        try {
          const { msg } = JSON.parse(line)
          const prefix = "[generation-diagnostic] "
          if (!msg?.startsWith(prefix)) continue
          const event = JSON.parse(msg.slice(prefix.length))
          if (event.stage !== "custom.poll" || event.provider_id !== "provider-magpiedesign" || event.state !== "running") continue
          const [tag, scope, job] = event.service_task_id.split(":")
          const match = origins.get(scope)
          if (tag !== "sd-save" || !match) continue
          const task = originalTask(match.route, job)
          const id = taskId(task)
          // Share a lazy snapshot across both log files for this scan only.
          match.saved ??= new Set(previewRecords(match.origin).map(record => record.source))
          if (match.saved.has(id)) continue
          const key = `${scope}:${id}`
          if (!queue.has(key)) queue.set(key, { scope, task, attempts: 0 })
        } catch { console.error("[minimax-design] Invalid SD polling receipt skipped.") }
      }
    }
    for (const [id, item] of queue) {
      const match = origins.get(item.scope)
      if (!match) { queue.delete(id); continue }
      if (item.busy || item.retry > Date.now()) continue
      item.busy = true
      try {
        await savePreview(match.origin, item.task, AbortSignal.timeout(15000))
        queue.delete(id)
        refresh()
      } catch {
        item.retry = Date.now() + 60000
        if (++item.attempts >= 3) queue.delete(id)
        console.error("[minimax-design] Could not index SD preview. Video download is independent.")
      } finally { item.busy = false }
      break
    }
  }
}

export function draftTool(getPaths, connection, refresh) {
  return {
    description: "Design SD 样片记录及正片查询。仅在用户看过样片并明确确认另行计费后才可以升级。",
    args: { type: "object", properties: { action: { type: "string", enum: ["save", "preview", "upgrade", "result"] },
      route: { type: "string", enum: [local, remote] }, job: { type: "string" }, handle: { type: "string" },
      confirm: { type: "boolean" } }, required: ["action", "route"], additionalProperties: false },
    async execute({ action, route, job, handle, confirm }, context) {
      const paths = getPaths()
      if (!paths) throw new Error("MiniMax Design 尚未初始化，请检查版本选择。")
      const origin = source(paths, connection(paths), route)
      if (!origin) throw new Error("原 Magpie 来源不可用。")
      const { folder } = origin
      if (action === "save") {
        await savePreview(origin, originalTask(route, job), context.abort)
        refresh()
        return { saved: true }
      }
      if (!/^[a-f0-9]{64}$/.test(handle)) throw new Error("请重新选择原来源的样片。")
      const file = path.join(folder, `${handle}.json`)
      if (!fs.existsSync(file)) throw new Error("找不到原样片，请检查账号和来源。")
      const record = read(file)
      if (action === "upgrade") {
        if (confirm !== true) throw new Error("请预览样片并明确确认升级费用。")
        if (record.upgrade) return { submitted: true }
        const preview = await xyq(origin, "result", { id: record.source }, context.abort)
        const task = decodeTask(record.source)
        const video = preview.videos?.[0]
        if (preview.status !== "succeeded" || video?.draft === false || video?.draftTaskId !== record.draftId || preview.team_id !== task.team) {
          throw new Error("原样片或团队不匹配，未提交升级。")
        }
        // Reserve before the billable call. An unknown outcome must never cause a second submission.
        try { fs.writeFileSync(`${file}.submitted`, "", { flag: "wx", mode: 0o600 }) }
        catch (error) {
          if (error.code !== "EEXIST") throw error
          throw new Error("已尝试升级，请查询原正片任务，禁止重复提交。")
        }
        try {
          const started = await xyq(origin, "generate", { source_task_id: record.source, video_index: 0 }, context.abort)
          const upgraded = decodeTask(started.id)
          if (upgraded.account !== task.account || upgraded.team !== task.team || upgraded.adaptation?.stage !== "draft_upgrade") {
            throw new Error("升级响应不匹配。")
          }
          write(file, { ...record, upgrade: taskId(upgraded) })
          return { submitted: true }
        } catch (error) {
          if (error.notAccepted) {
            fs.unlinkSync(`${file}.submitted`)
            throw error
          }
          throw new Error("升级结果待核对，请在原小云雀账号查看任务，禁止重复提交。")
        }
      }
      const preview = action === "preview"
      if (!preview && (action !== "result" || !record.upgrade)) throw new Error("没有可查询的正片任务。")
      const result = await xyq(origin, "result", { id: preview ? record.source : record.upgrade }, context.abort)
      if (result.status === "running") return { status: "running" }
      const video = result.videos?.[0]
      if (result.status !== "succeeded" || !video?.url || (preview ? video.draftTaskId !== record.draftId : video.draft === true)) {
        throw new Error("未取得对应视频，请查询原任务。")
      }
      const url = new URL(video.url)
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("正片下载地址无效。")
      return { status: "done", url: url.href }
    },
  }
}
