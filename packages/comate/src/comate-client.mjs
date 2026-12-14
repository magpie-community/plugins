import { randomUUID } from "node:crypto"

export const DEFAULT_HOST = "https://comate.baidu.com"
const AUTOWORK = "/api/aidevops/autocomate/rest/autowork"

export const DEFAULTS = Object.freeze({
  host: DEFAULT_HOST,
  ide: "zulucli",
  ideVersion: "1.7.21",
  pluginVersion: "4.13.0",
  agentId: "1",
  agentName: "Zulu",
  agentVersion: 12,
  idleTimeoutMs: 300_000,
})

export class ComateError extends Error {
  constructor(message, { status = 502, code, kind = "upstream" } = {}) {
    super(message)
    this.name = "ComateError"
    this.status = status
    this.code = code
    this.kind = kind
  }
}

export function redact(text, ...secrets) {
  let out = String(text ?? "")
  for (const secret of secrets) {
    const raw = String(secret ?? "")
    if (raw.length < 4) continue
    out = out.split(raw).join("***")
    const encoded = encodeURIComponent(raw)
    if (encoded !== raw) out = out.split(encoded).join("***")
  }
  return out
}

export function trimHost(host) {
  return String(host || DEFAULT_HOST).trim().replace(/\/+$/, "").replace(/\/api$/, "")
}

export function resolveConfig(options = {}) {
  const cfg = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS)) {
    if (options[key] !== undefined && options[key] !== "") cfg[key] = options[key]
  }
  cfg.host = trimHost(cfg.host)
  return cfg
}

export function userHeaders(license, cfg) {
  const encoded = encodeURIComponent(license || "")
  return {
    "login-name": encoded,
    "Uuap-login-name": encoded,
    "X-Source": "COMATE",
    "Content-Type": "application/json",
    "plugin-version": `${cfg.ide}-${cfg.pluginVersion}`,
    "x-skip-fcnap": "yes",
    "Accept-Language": "zh-CN,zh",
  }
}

export function clientInfo(license, cfg) {
  return {
    username: license,
    ide: cfg.ide,
    ideVersion: cfg.ideVersion,
    pluginVersion: cfg.pluginVersion,
  }
}

function unwrap(json, what, license) {
  const code = json?.code
  const msg = redact(json?.message || "", license)
  if (code === 401) {
    throw new ComateError(`Comate 拒绝了 license（${what}）: ${msg || "unauthorized"}`, {
      status: 401,
      code,
      kind: "auth",
    })
  }
  if (code === 429) {
    throw new ComateError(`Comate 额度或频率超限（${what}）: ${msg || "rate limited"}`, {
      status: 429,
      code,
      kind: "quota",
    })
  }
  if (typeof code === "number" && (code < 200 || code >= 300)) {
    throw new ComateError(`Comate ${what} 失败: ${msg || code}`, { status: 502, code })
  }
  return json?.data
}

async function readJson(res, what, license) {
  const text = await res.text()
  if (res.status === 401 || res.status === 403) {
    throw new ComateError(`Comate ${what}: HTTP ${res.status}`, { status: 401, kind: "auth" })
  }
  if (res.status === 429) {
    throw new ComateError(`Comate ${what}: HTTP 429`, { status: 429, kind: "quota" })
  }
  if (!res.ok) {
    throw new ComateError(`Comate ${what}: HTTP ${res.status} ${redact(text.slice(0, 300), license)}`, {
      status: 502,
    })
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ComateError(`Comate ${what}: 非 JSON 响应 ${redact(text.slice(0, 200), license)}`, {
      status: 502,
    })
  }
}

export function createClient({ license, options = {}, fetchImpl } = {}) {
  if (!license || typeof license !== "string" || !license.trim()) {
    throw new ComateError("缺少 Comate license，请先完成登录", { status: 401, kind: "auth" })
  }
  const cfg = resolveConfig(options)
  const f = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const lic = license.trim()

  async function postJson(path, body, what, signal) {
    const res = await f(cfg.host + path, {
      method: "POST",
      headers: { ...userHeaders(lic, cfg), "X-Trace-Id": randomUUID() },
      body: JSON.stringify(body),
      signal,
    })
    return unwrap(await readJson(res, what, lic), what, lic)
  }

  return {
    cfg,

    async validate(signal) {
      const res = await f(`${cfg.host}/api/key/valid/${encodeURIComponent(lic)}`, {
        headers: userHeaders(lic, cfg),
        signal,
      })
      const json = await readJson(res, "license 校验", lic)
      return Boolean(json?.data)
    },

    async listModels(signal) {
      const query = new URLSearchParams({
        key: lic,
        type: "ZULU",
        repoName: "",
        loopVersion: "v2",
        zuluVersion: cfg.pluginVersion,
        source: "plugin",
      })
      const res = await f(`${cfg.host}/api/v2/api/models/available?${query}`, {
        headers: userHeaders(lic, cfg),
        signal,
      })
      const json = await readJson(res, "模型列表", lic)
      const data = json?.data
      if (Array.isArray(data)) return data
      if (Array.isArray(data?.models)) return data.models
      if (typeof json?.code === "number") unwrap(json, "模型列表", lic)
      return []
    },

    async createConversation(signal) {
      const data = await postJson(`${AUTOWORK}/v2/conversation`, { ...clientInfo(lic, cfg) }, "创建会话", signal)
      if (data?.id == null) throw new ComateError("Comate 创建会话未返回 id")
      return data.id
    },

    async createTask(conversationId, signal, { agentId = cfg.agentId, agentName = cfg.agentName } = {}) {
      const data = await postJson(
        `${AUTOWORK}/v2/task`,
        {
          conversationId,
          ...clientInfo(lic, cfg),
          agentId,
          agentInfo: { agentId, agentName, isProjectAgent: false },
        },
        "创建任务",
        signal,
      )
      if (data?.taskId == null) throw new ComateError("Comate 创建任务未返回 taskId")
      return data.taskId
    },

    async uploadFile({ name, mime, base64 }, signal) {
      const data = await postJson(
        `${AUTOWORK}/v1/file/upload`,
        { fileName: name, contentType: mime, scene: "Composer", fileData: base64 },
        "上传图片",
        signal,
      )
      if (data?.id == null) throw new ComateError("Comate 上传图片未返回 id")
      return { id: data.id, url: data.url }
    },

    async createSession(signal, taskOpts = {}) {
      const conversationId = await this.createConversation(signal)
      const taskId = await this.createTask(conversationId, signal, taskOpts)
      return { conversationId, taskId }
    },

    buildExecuteBody({
      session,
      query,
      modelKey,
      systemReminder,
      toolUseResults = [],
      contexts = [],
      isUserQuery = true,
      isFirstQuery = true,
      thinkingEnabled,
      effort,
      hasMcp = false,
      skillInfos,
      agentId = cfg.agentId,
      agentName = cfg.agentName,
    }) {
      const body = {
        ...clientInfo(lic, cfg),
        taskId: session.taskId,
        conversationId: session.conversationId,
        agentId,
        query: query ?? "",
        modelKey,
        thinkingEnabled,
        effort,
        sendMode: "normal",
        startGoal: false,
        hasMcp: !!hasMcp,
        isUserQuery,
        isMockQuery: false,
        localIndex: false,
        agentVersion: Number(cfg.agentVersion) || DEFAULTS.agentVersion,
        systemReminder: systemReminder ?? "",
        uploadBaseInfo: {
          extName: cfg.ide,
          extVersion: cfg.pluginVersion,
          ideType: cfg.ide,
          ideName: cfg.ide,
          ideVersion: cfg.ideVersion,
          vcsType: "git",
          vcsRepo: "",
          vcsBranchName: "",
          license: lic,
          pluginVersion: cfg.pluginVersion,
          triggerSource: "",
        },
        sysInfo: {
          os: process.platform,
          defaultShell: "",
          homeDir: "",
          installedCommands: [],
          notInstalledCommands: [],
          workspacePath: "",
        },
        contexts,
        toolUseResults,
        subAgents: [],
        extendUserQueryInfo: { commands: [], skills: [], subagents: [], rules: [] },
        extend: { isMultiWorkspace: false, useWorkflow: false },
        agentInfo: {
          type: "main",
          agentId,
          agentName,
          isProjectAgent: false,
          isCustomAgent: false,
        },
      }
      if (isFirstQuery) body.isFirstQuery = true
      if (Array.isArray(skillInfos)) body.skillInfos = skillInfos
      return body
    },

    async *execute(body, signal) {
      const ctrl = new AbortController()
      const onAbort = () => ctrl.abort(signal?.reason)
      if (signal) {
        if (signal.aborted) ctrl.abort(signal.reason)
        else signal.addEventListener("abort", onAbort, { once: true })
      }
      let idleTimer
      const kick = () => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(
          () => ctrl.abort(new Error("Comate SSE stream idle timeout")),
          Number(cfg.idleTimeoutMs) || DEFAULTS.idleTimeoutMs,
        )
      }
      kick()
      try {
        const res = await f(`${cfg.host}${AUTOWORK}/v2/execute`, {
          method: "POST",
          headers: {
            ...userHeaders(lic, cfg),
            "X-Trace-Id": randomUUID(),
            Accept: "text/event-stream",
          },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        })
        const ct = res.headers.get("content-type") || ""
        if (!ct.includes("text/event-stream")) {
          const json = await readJson(res, "执行", lic)
          unwrap(json, "执行", lic)
          throw new ComateError(`Comate 执行未返回事件流: ${redact(JSON.stringify(json).slice(0, 300), lic)}`)
        }
        for await (const ev of parseSSE(res.body)) {
          kick()
          const type = ev?.content?.type
          const detail = ev?.content?.detail
          if (type === "EXCEPTION") {
            const rawMsg = redact(detail?.exceptionMsg ?? "", lic)
            if (/model\.unavailable/i.test(rawMsg)) {
              throw new ComateError(`Comate 服务端当前该模型不可用（${rawMsg}）`, { status: 503, kind: "unavailable" })
            }
            throw new ComateError(`Comate 执行异常: ${rawMsg}`, { status: 502 })
          }
          if (type === "QUOTA_EXCEED" || type === "DOWNGRADE") {
            throw new ComateError(`Comate 额度不足: ${redact(JSON.stringify(detail ?? {}), lic)}`, {
              status: 429,
              kind: "quota",
            })
          }
          if (type === "NEED_RETRY_EXCEPTION") {
            throw new ComateError(`Comate 要求重试: ${redact(detail?.exceptionMsg ?? "", lic)}`, { status: 503 })
          }
          yield ev
        }
      } finally {
        clearTimeout(idleTimer)
        signal?.removeEventListener?.("abort", onAbort)
      }
    },
  }
}

export async function* parseSSE(body) {
  if (!body) return
  const decoder = new TextDecoder()
  let buf = ""
  const parseLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, "")
    if (!line || line.startsWith(":")) return undefined
    if (/^(event|id|retry):/.test(line)) return undefined
    const data = line.replace(/^data:/, "").trim()
    if (!data || data === "[DONE]") return undefined
    try {
      return JSON.parse(data)
    } catch {
      return undefined
    }
  }
  for await (const chunk of body) {
    buf += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
    let idx
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      const ev = parseLine(line)
      if (ev) yield ev
    }
  }
  buf += decoder.decode()
  const last = parseLine(buf)
  if (last) yield last
}
