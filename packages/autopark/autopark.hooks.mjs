// autopark: 供应商返回余额/额度不足时，若它没有别的可用模型，就把它关掉。
//
// 触发信号（按可靠性排序）：
//   1. rests.json —— magpie 自己写的「因余额/额度不足而休息」记录，
//      why 为 credit 或 quota（或 error 命中 patterns）。一个 key 供应商
//      的余额是全账号共享的，它休息就等于它下面所有模型都不可用了。
//   2. usage.jsonl —— 兜底：relay 类供应商有时不写 rests.json；扫描新增
//      行的 err/error 命中余额模式时也触发。
//
// 命中后调用 POST /v1/magpie/admin/provider/off 关掉该供应商（需一个
// admin=local 的 gateway key，本插件自己从 caller-keys.json 找）。
// 关掉后是永久的 off:true，不会像「休息」那样自己复活；要恢复去
// magpie 里重新打开，或 magpie provider / 管理 API 的 on。
//
// 所有动作都是 fire-and-forget，绝不抛异常、绝不阻塞请求。

import { readFileSync, writeFileSync, existsSync, statSync, openSync, readSync, closeSync } from "node:fs"
import { paths, gatewayAddr, adminKey, providersMap } from "./paths.mjs"

// magpie 的 ctx.options 只带用户显式改过的字段，不会合并 package.json
// 里的默认值，所以这里自己合并。
const DEFAULTS = {
  enabled: true,
  dryRun: true,
  disableKeyProviders: true,
  disableSubscriptions: false,
  // 我们关掉的供应商，一旦 magpie 把它从 rests.json 移除（窗口重置或
  // 签到到账，magpie 确认余额回来了），就自动重新打开。关掉：永久关。
  recover: true,
  patterns: ["余额不足", "额度不足", "insufficient", "out of credit", "out of balance",
    "no balance", "no credit", "payment required", "余额", "额度",
    "credit.*(exhaust|0|empty)", "quota.*(exhaust|insufficient)"],
  excludePatterns: ["rate limit", "rate_limit", "too many requests", "\\brpm\\b", "\\btpm\\b"],
  matchStatuses: [402],
  matchAny4xx: true,
  providers: [],
  except: [],
}
function mergeOptions(raw) {
  const o = { ...DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}) }
  return o
}

// 已被本插件关掉的供应商 id -> {at, why, error}，写在 state 文件里，
// 避免重复调用 API，也方便查看。
const STATE = () => paths().state
let disabledByUs = null
let lastOffsets = null // { usage: bytes, rests: mtime }
// 已入队等待关闭的供应商 id，避免队列跑完前被重复入队（内存态，不写盘）
const pending = new Set()

function loadState() {
  if (disabledByUs) return
  disabledByUs = {}
  lastOffsets = { usage: 0, restsMtime: 0 }
  try {
    const raw = JSON.parse(readFileSync(STATE(), "utf8"))
    if (raw && typeof raw === "object") {
      if (raw.disabled && typeof raw.disabled === "object") disabledByUs = raw.disabled
      if (raw.offsets && typeof raw.offsets === "object") lastOffsets = { ...lastOffsets, ...raw.offsets }
    }
  } catch {}
  // 第一次运行：以当前 usage 大小为起点，不回放历史
  if (!lastOffsets.usage) {
    try { lastOffsets.usage = existsSync(paths().usage) ? statSync(paths().usage).size : 0 } catch {}
  }
}

function saveState() {
  try {
    writeFileSync(STATE(), JSON.stringify({ disabled: disabledByUs, offsets: lastOffsets }, null, 2))
  } catch {}
}

// ---------- 余额/额度模式匹配 ----------
function compilePatterns(list) {
  const out = []
  for (const p of list || []) {
    if (typeof p !== "string" || !p.trim()) continue
    try { out.push(new RegExp(p, "i")) } catch { out.push(new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) }
  }
  return out
}

function matchesAny(text, patterns) {
  if (!text) return false
  const s = String(text)
  return patterns.some((re) => re.test(s))
}

function isBalanceError(errorText, status, opts) {
  if (typeof errorText !== "string") return false
  const inc = compilePatterns(opts.patterns)
  const exc = compilePatterns(opts.excludePatterns)
  // 命中排除词（纯限流）就不算
  if (matchesAny(errorText, exc)) return false
  // 明确的余额词命中
  if (matchesAny(errorText, inc)) return true
  // 402 本身就是支付/余额语义，直接算
  if (opts.matchStatuses && opts.matchStatuses.includes(Number(status))) return true
  // 4xx 里带余额相关默认词
  if (opts.matchAny4xx && status >= 400 && status < 500) {
    return /(balance|credit|quota|余额|额度|insufficient|exhaust|payment|overdue|欠费|余额不足)/i.test(errorText)
  }
  return false
}

// ---------- 判断供应商是否该被管 ----------
// key 供应商：有 key 且有 chat/responses/baseAPI/anthropic 任一地址，
// 且不是多账号订阅（订阅走 logins，不在 providers.json 里以 key 形式）。
function isKeyProvider(p) {
  if (!p) return false
  const hasUrl = !!(p.chat || p.responses || p.anthropic || p.baseAPI || p.decide)
  return !!p.key && hasUrl
}

function providerAllowed(id, name, opts) {
  const prov = [id, name].filter(Boolean).map(String)
  if (Array.isArray(opts.except) && opts.except.length) {
    if (prov.some((x) => opts.except.some((e) => x === e || x.startsWith(e + "/")))) return false
  }
  if (Array.isArray(opts.providers) && opts.providers.length) {
    return prov.some((x) => opts.providers.some((e) => x === e || x.startsWith(e + "/")))
  }
  return true
}

// ---------- 关掉供应商 ----------
// 先同步做资格判断，真正的 HTTP 调用放进串行队列，避免多个供应商同时
// 命中时竞争写 providers.json 丢写。
function disableProvider(id, reason, opts) {
  if (!opts.enabled || !id) return
  const prev = disabledByUs[id]
  if (prev && !prev.dryRun) return          // 已真关，不动
  if (prev && prev.dryRun && opts.dryRun) return // 干跑期内不重复
  loadState()
  const { byId } = providersMap()
  const p = byId.get(id)
  if (!p) return
  // 本就 off（多半你手动关的）：不接管。
  if (p.off) return
  if (!providerAllowed(id, p.name, opts)) return
  const key = isKeyProvider(p)
  if (key && !opts.disableKeyProviders) return
  if (!key && !opts.disableSubscriptions) return

  if (opts.dryRun) {
    console.log(`[autopark] DRY RUN 会关闭供应商: ${id} (${p.name}) — ${reason}`)
    disabledByUs[id] = { at: Date.now(), why: reason, dryRun: true }
    saveState()
    return
  }

  const name = p.name
  if (pending.has(id)) return
  pending.add(id)
  enqueue(async () => {
    try {
      loadState()
      const after = disabledByUs[id]
      if (after && !after.dryRun) return
      const cur = providersMap().byId.get(id)
      // 本来就已经 off（很可能是你手动关的）：不接管，避免恢复逻辑误开它。
      if (!cur || cur.off) return
      const k = adminKey()
      if (!k) {
        console.log(`[autopark] 想关闭 ${id} 但没有 admin gateway key；先跑 magpie gateway-key add autopark && magpie gateway-key admin <id> local`)
        return
      }
      const addr = gatewayAddr()
      try {
        const r = await fetch(`http://${addr}/v1/magpie/admin/provider/off`, {
          method: "POST",
          headers: { "Authorization": `Bearer ${k}`, "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        })
        const txt = await r.text().catch(() => "")
        if (r.ok) {
          console.log(`[autopark] 已关闭供应商 ${id} (${name}) — ${reason}`)
          // 记下关闭原因和「我们关掉时它还在 rests 里」，恢复逻辑据此判断。
          disabledByUs[id] = { at: Date.now(), offAt: Date.now(), why: reason }
          saveState()
        } else {
          console.log(`[autopark] 关闭 ${id} 失败 ${r.status}: ${txt.slice(0, 200)}`)
        }
      } catch (e) {
        console.log(`[autopark] 关闭 ${id} 异常: ${e?.message ?? e}`)
      }
    } finally {
      pending.delete(id)
    }
  })
}

// ---------- 自动恢复：签到到账 / 窗口重置后重新打开 ----------
// magpie 周期重读余额；窗口重置或签到到账时，它会把 rests.json 里那条
// 休息记录删掉。我们关掉的供应商一旦不再出现在 rests.json，就说明余额
// 回来了，调 provider/on 重新打开，只动我们自己关过的。
function recoverProviders(rests, opts) {
  if (!opts.recover) return
  for (const [id, rec] of Object.entries(disabledByUs)) {
    if (!rec || rec.dryRun) continue
    if (pending.has(id)) continue
    // 还在 rests 里：余额没回来，不动
    if (rests[id]) continue
    // 重新读一次：可能你手动又开/关了
    const cur = providersMap().byId.get(id)
    if (!cur || !cur.off) {
      // 已经被打开了（可能是你手动开的）：从我们的记录里移除，不再管
      delete disabledByUs[id]
      saveState()
      continue
    }
    if (!providerAllowed(id, cur.name, opts)) continue
    const name = cur.name
    pending.add(id)
    enqueue(async () => {
      try {
        const k = adminKey()
        if (!k) return
        const addr = gatewayAddr()
        const r = await fetch(`http://${addr}/v1/magpie/admin/provider/on`, {
          method: "POST",
          headers: { "Authorization": `Bearer ${k}`, "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        })
        const txt = await r.text().catch(() => "")
        if (r.ok) {
          console.log(`[autopark] 余额已恢复，重新打开供应商 ${id} (${name})`)
          // 重新打开后从记录移除：它若再次欠费会被重新检测并关闭。
          delete disabledByUs[id]
          saveState()
        } else {
          console.log(`[autopark] 重新打开 ${id} 失败 ${r.status}: ${txt.slice(0, 200)}`)
        }
      } catch (e) {
        console.log(`[autopark] 重新打开 ${id} 异常: ${e?.message ?? e}`)
      } finally {
        pending.delete(id)
      }
    })
  }
}

// ---------- 触发器 1：rests.json ----------
function scanRests(opts) {
  const p = paths()
  // rests.json 很小（几十条），每次都全量读；只跳过已真实关闭的。
  // 不用 mtime 早退——否则 dryRun 标记后切到真实模式时不会重新评估。
  let rests = {}
  try { rests = JSON.parse(readFileSync(p.dir + "/rests.json", "utf8")) || {} } catch { return }
  for (const [id, r] of Object.entries(rests)) {
    if (!r || typeof r !== "object") continue
    const prev = disabledByUs[id]
    if (prev && !prev.dryRun) continue
    const why = String(r.why || r.by || "")
    const status = Number(r.status)
    const errorText = r.error || r.said || ""
    const isCreditQuota = /credit|quota|balance|insufficient|额度|余额/i.test(why)
    if (!isCreditQuota && !isBalanceError(errorText, status, opts)) continue
    disableProvider(id, `rests: ${why || "balance"} ${errorText}`.slice(0, 200), opts)
  }
  // 反过来：我们关掉的供应商若已不在 rests 里，说明余额恢复了，重新打开。
  recoverProviders(rests, opts)
}

// ---------- 触发器 2：usage.jsonl 兜底 ----------
function tailUsage() {
  const p = paths().usage
  let size = 0
  try { size = statSync(p).size } catch { return null }
  if (size <= lastOffsets.usage) { lastOffsets.usage = size; return "" }
  let fh
  try {
    fh = openSync(p, "r")
    const buf = Buffer.alloc(size - lastOffsets.usage)
    readSync(fh, buf, 0, buf.length, lastOffsets.usage)
    lastOffsets.usage = size
    return buf.toString("utf8")
  } catch {
    return ""
  } finally {
    if (fh !== undefined) try { closeSync(fh) } catch {}
  }
}

function scanUsage(opts) {
  const text = tailUsage()
  if (!text) return
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    // 只看真正发给模型的行（source != probe / model_list / api_detect）
    if (row.source === "probe" || row.kind === "model_list" || row.kind === "api_detect") continue
    const status = Number(row.status)
    if (!status || (status >= 200 && status < 400)) {
      // 但成功行的 fallback 字段里可能含上游失败信息（magpie 倒换成功）
      if (row.fallback) scanFallbackText(row.fallback, status, opts)
      continue
    }
    const errText = row.err || row.error || ""
    if (isBalanceError(errText, status, opts) && row.provider) {
      disableProvider(row.provider, `usage: ${status} ${errText}`.slice(0, 200), opts)
    }
  }
}

// fallback 文本格式："provA: ...err...; provB: ...err..."；逐个供应商拆
function scanFallbackText(fallback, _status, opts) {
  if (typeof fallback !== "string") return
  const parts = fallback.split(/;\s*(?=[a-zA-Z0-9_\-.]+:\s)/)
  for (const part of parts) {
    const m = part.match(/^([a-zA-Z0-9_\-.]+):\s*(.+)$/)
    if (!m) continue
    const [, prov, msg] = m
    if (isBalanceError(msg, 429, opts)) {
      disableProvider(prov, `fallback: ${msg}`.slice(0, 200), opts)
    }
  }
}

// ---------- 串行关闭队列 ----------
// 多个供应商同时命中时，admin/off 会竞争写 providers.json，必须串行。
let closeQueue = Promise.resolve()
function enqueue(fn) {
  closeQueue = closeQueue.then(() => fn(), () => {})
  return closeQueue
}

// ---------- 去抖扫描 ----------
let timer = null
let latestOpts = null
function schedule(opts) {
  latestOpts = opts
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    const o = latestOpts
    if (!o) return
    try {
      loadState()
      scanRests(o)
      scanUsage(o)
      saveState()
    } catch (e) {
      console.log(`[autopark] scan error: ${e?.message ?? e}`)
    }
  }, 1200)
}

// ---------- magpie hooks ----------
export function onRequest(_body, _ctx) {
  return undefined // 不改任何请求
}

export async function onResponse(_reply, ctx) {
  try {
    const o = mergeOptions(ctx?.options)
    if (o.enabled === false) return
    schedule(o)
  } catch {}
  return
}

// 模块加载时也跑一次：装完插件后立刻检查当前 rests.json，不用等下一个请求。
// 用 DEFAULTS（dryRun:true），安全；真正的选项会在第一个 onResponse 覆盖。
try {
  loadState()
  schedule(mergeOptions({}))
} catch {}
