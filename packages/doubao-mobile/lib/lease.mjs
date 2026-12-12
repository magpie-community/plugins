/**
 * 临时会话的建立与清理。
 *
 * 豆包工作每问一次就产生一个会话，客户端侧边栏会一直留着。插件发出的是
 * 临时会话（conversation_type=3），请求结束就删掉，靠 local_conversation_id
 * 在历史列表里认领自己的那条，避免误删用户自己的对话。
 *
 * 清理记录落盘，进程被杀后下次请求前会补做，不会留下孤儿会话。
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ProviderError } from './errors.mjs'

const active = new Set()
const LOCAL_ID = /^local_[a-f0-9]{32}$/
// 延迟清理的截止时间：任务被取消/超时后，上游可能还在服务端跑，至少留这么久再删。
// 与服务端 STREAM_TIMEOUT_CONTROL.max_retry_duration_ms（6 小时）同量级。
export const DEFERRED_CLEANUP_MS = 6 * 60 * 60_000
const CLAIM_GRACE_MS = 600_000
const LIVE_RECORD_MS = 300_000
// 模块级：同一时间只跑一个补扫。两个实例的补扫重叠会互相干扰——
// 一个刚把孤儿 claim 恢复成原名，另一个就把它当过期记录删掉。
// 后到的 begin 直接加入正在跑的那一个，不另起一个。
let sweepInFlight = null

/** 测试与诊断用：当前在跑的那次补扫（没有则是 null）。 */
export function sweepState() {
  return sweepInFlight
}

function cacheRoot() {
  if (process.env.DOUBAO_WORK_CACHE) return process.env.DOUBAO_WORK_CACHE
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'magpie-doubao-mobile')
  }
  return join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'magpie-doubao-mobile')
}

/** 豆包的 IM 接口：cmd + sequence_id + uplink_body */
async function im(session, path, cmd, key, body) {
  const response = await session.request(
    path,
    { cmd, sequence_id: randomUUID(), channel: 2, version: '1', uplink_body: { [key]: body } },
    AbortSignal.timeout(30_000),
    {},
    { 'Content-Type': 'application/json; encoding=utf-8' },
  )
  const data = await response.json()
  if (data.status_code !== 0) {
    throw new ProviderError(`豆包会话接口失败：${data.status_desc || '未知错误'}（${data.status_code}）`, 502, 'conversation_api_error')
  }
  if (!data.downlink_body) throw new ProviderError('豆包会话接口缺少响应数据。', 502, 'invalid_conversation_response')
  return data.downlink_body
}

async function findOwned(session, record) {
  let cursor = '0'
  const seen = new Set()
  for (let page = 0; page < 10; page++) {
    const data = await im(session, '/im/chain/recent_conv', 3200, 'pull_recent_conv_chain_uplink_body', {
      api_version: 1,
      conv_version: Number(cursor),
      direction: cursor === '0' ? 3 : 1,
      limit: 50,
      message_count_per_conv: 0,
      option: { not_need_message: true, need_complete_conversation: true, need_coco_conversation: true, need_coco_bot: true },
    })
    const chain = data.pull_recent_conv_chain_downlink_body
    if (String(chain?.user_id ?? '') !== String(session.uid)) {
      throw new ProviderError('临时会话清理的账号校验失败。', 401, 'account_changed')
    }
    if (!Array.isArray(chain?.cells) || typeof chain.has_more !== 'boolean') {
      throw new ProviderError('豆包历史列表格式发生变化。', 502, 'invalid_conversation_response')
    }
    for (const cell of chain.cells) {
      const conversation = cell.conversation
      if (conversation?.conv_extra?.local_conversation_id !== record.localId) continue
      if (String(conversation.bot_id) !== String(record.bot) || !/^[1-9]\d*$/.test(String(conversation.conversation_id))) {
        throw new ProviderError('临时会话归属校验失败。', 502, 'conversation_ownership_error')
      }
      return String(conversation.conversation_id)
    }
    if (!chain.has_more) return undefined
    cursor = String(chain.next_conv_version)
    if (!/^[1-9]\d*$/.test(cursor) || seen.has(cursor)) {
      throw new ProviderError('豆包历史列表分页游标无效。', 502, 'invalid_conversation_response')
    }
    seen.add(cursor)
  }
  return undefined
}

async function removeOwned(session, record) {
  const id = record.conversationId || await findOwned(session, record)
  if (!id) return false
  const data = await im(session, '/im/conversation/batch_del_user_conv', 4171, 'batch_delete_user_conversation_uplink_body', {
    conversation_id: [id], delete_all: false, conversation_type: 3,
  })
  const result = data.batch_delete_user_conversation_downlink_body?.result
  if (!result || typeof result[id] !== 'boolean') {
    throw new ProviderError('豆包未确认临时会话的删除结果。', 502, 'conversation_cleanup_failed')
  }
  return true
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true }
  catch (error) { return error.code !== 'ESRCH' }
}

export class ConversationLease {
  /**
   * @param {object} session 已验证的账号会话
   * @param {object} body 上游请求体（取 client_meta.local_conversation_id）
   * @param {{ taskMode?: boolean }} [options] taskMode 会把标记写进落盘记录：
   *   进程在任务中途被杀时，下次 begin() 才能认出「这条不能立刻删」。
   */
  constructor(session, body, options = {}) {
    if (!session.uid || !session.profile) throw new Error('临时会话必须绑定已验证的账号。')
    this.session = session
    this.dir = join(cacheRoot(), 'conversations', createHash('sha256').update(`${session.profile}:${session.uid}`).digest('hex'))
    // 任务记录从一开始就带截止时间：进程若在任务中途被杀，磁盘上的记录
    // 已经是一份「延迟清理记录」，下次 begin() 不用再推时间也不会提前删。
    this.record = options.taskMode
      ? {
          localId: body.client_meta.local_conversation_id,
          bot: session.bot,
          startedAt: Date.now(),
          pid: process.pid,
          taskMode: true,
          cleanupAfter: Date.now() + DEFERRED_CLEANUP_MS,
        }
      : {
          localId: body.client_meta.local_conversation_id,
          bot: session.bot,
          startedAt: Date.now(),
          pid: process.pid,
        }
    if (!LOCAL_ID.test(this.record.localId)) throw new Error('临时会话标识格式异常。')
    this.file = join(this.dir, `${this.record.localId}.json`)
    this.started = false
    this.deferred = false
    this.timer = undefined
    // 串行化落盘：两个并发 persist（observe 记会话 id / deferCleanup 写截止时间）
    // 各自先快照 record 再 rename，后到的会把先到的字段整体覆盖回去。
    // 链式排队保证写入顺序等于调用顺序，最后落盘的一定是最新快照。
    this.pending = Promise.resolve()
  }

  /** 写临时文件再替换，避免并发读者看到半截 JSON */
  async write(file, record) {
    const temp = `${file}.${randomUUID()}.part`
    await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  }

  /** 所有落盘都走这条链，保证并发调用按顺序生效、不互相覆盖。 */
  persist() {
    const snapshot = JSON.stringify(this.record)
    const run = this.pending.then(() => this.write(this.file, JSON.parse(snapshot)))
    // 失败也要放行后续写入（否则一次目录不可写会把整条链永久卡住）；
    // 本次调用的错误仍原样交给自己的调用方。
    this.pending = run.catch(() => {})
    return run
  }

  async begin() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    // 补扫只看这次 begin() 开始时的目录快照：旧实现里两次 readdir 都发生在
    // begin() 返回之前，之后才出现的文件（比如别的进程刚崩溃留下的 claim）
    // 本轮看不到，留给下一次 begin()。后台补扫若用实时 readdir，会和别的
    // begin 的补扫互相干扰（一个刚恢复的孤儿 claim 会被另一个当场删掉）。
    const names = await readdir(this.dir)
    // 先落盘自己的记录再返回：补扫旧记录（findOwned 要翻历史列表，
    // 线上实测 ~6s）不再挡在发请求之前，改为后台跑。
    // 本条记录已进 active，补扫会跳过它；失败留给下一次 begin()，不影响本次请求。
    active.add(this.file)
    try { await this.persist(); this.started = true }
    catch (error) { active.delete(this.file); throw error }
    // 挂在实例上只为可观测：生产代码从不等它，测试用它等补扫跑完再断言。
    // 单飞：已有补扫在跑时直接加入它，不另起一个（见 sweepInFlight）。
    //
    // 重置守卫比对的是这次起的那个 promise（局部 p），不是 this.sweep：
    // 后者是可写的实例字段，每次 begin() 末尾都会被重写。判据挂在它上面，就比较
    // 「最后调用 begin 的实例」而不是「起这次补扫的 promise」，补扫跑的中途又有人
    // begin 就会判错，守卫清不掉，孤儿会话补扫从此静默失效。
    if (!sweepInFlight) {
      const p = this.sweepStale(names).catch(() => { /* 下一次 begin() 补扫 */ })
      sweepInFlight = p
      p.finally(() => { if (sweepInFlight === p) sweepInFlight = null })
    }
    this.sweep = sweepInFlight
  }

  /** 补扫上次留下的过期清理记录（后台跑，不阻塞 begin）。 */
  async sweepStale(names) {
    for (const name of names) {
      const match = /^(local_[a-f0-9]{32}\.json)$/.exec(name)
      if (!match) continue
      const file = join(this.dir, name)
      if (active.has(file)) continue
      let raw
      try { raw = await readFile(file, 'utf8') }
      catch (error) { if (error.code === 'ENOENT') continue; throw error }
      let record
      try { record = JSON.parse(raw) } catch { continue }
      if (record?.bot !== this.record.bot) continue
      // 延迟清理：约定的截止时间之前谁都不许删。任务被取消后上游可能还在跑，
      // 提前删会让用户看不到任务进度；记录里 cleanupAfter 一过就轮到清理。
      if (Number.isFinite(record.cleanupAfter) && record.cleanupAfter > Date.now()) continue
      // 任务记录（begin 时就把 taskMode + cleanupAfter 落盘）哪怕进程已经死了，
      // 也不能按普通记录的「5 分钟活进程」规则立刻删：服务端任务可能还在跑。
      // 没有 cleanupAfter 的（旧版/手工写出的）按 startedAt + DEFERRED_CLEANUP_MS
      // 推截止时间；连 startedAt 都没有的记录无法判断任务跑了多久，一律不删。
      if (record.taskMode === true) {
        // 所属进程还活着说明任务正在跑（本进程会自己的 finish / 定时器收尾）
        if (record.pid !== process.pid && processAlive(record.pid)) continue
        if (!Number.isFinite(record.startedAt)) continue
        if (record.startedAt + DEFERRED_CLEANUP_MS > Date.now()) continue
      } else if (!Number.isFinite(record.cleanupAfter)) {
        // 5 分钟内的活进程记录当作并发请求，跳过。
        // 但已过期的延迟记录例外：那个请求早已结束（只是被推迟删除），
        // 发起它的正是本进程，活进程判据在这里只会挡住自己。
        if (Date.now() - record.startedAt < LIVE_RECORD_MS && processAlive(record.pid)) continue
      }
      // 原子领取：rename 只有一个进程能成功，避免两个插件实例对同一条记录
      // 同时发删除请求（第二条会拿到「不存在」而误判清理失败）。
      const claim = `${file}.${process.pid}.${randomUUID()}.claim`
      // claimAt 让别的进程知道这条领取仍在进行中，不要抢着回收。
      // 必须在 rename 之前就落盘：先 rename 再写会留下一个「claim 已存在但没有
      // claimAt」的窗口，孤儿回收逻辑会把正在删除中的记录抢回原名。
      record.claimAt = Date.now()
      // 本实例自己的记录不写回这条文件：this.pending 队列里可能正排着自己的
      // persist（observe 的会话 id 落盘等），和这里的写回并发，会把 claimAt 冲掉。
      // 领取只靠 rename 的原子性，写回只是给别的进程看的提示。
      if (file !== this.file) {
        try { await this.write(file, record) } catch { continue }
      }
      try {
        await rename(file, claim)
      } catch { continue }
      try {
        await removeOwned(this.session, record)
        await unlink(claim)
      } catch {
        // 删除失败：把领取文件改回原名，留给下一次 begin() 补删。
        // 不改回去的话它不匹配上面的文件名规则，会永久变成孤儿。
        delete record.claimAt
        try { await this.write(claim, record) } catch { /* 目录不可写 */ }
        try { await rename(claim, file) } catch { /* 留给人工排查 */ }
      }
    }
    // 上次进程在领取后崩掉留下的 .claim：只回收「领取已超过 10 分钟」的，
    // 避免和另一个实例正在进行的删除抢同一条记录。
    for (const name of names) {
      const match = /^(local_[a-f0-9]{32}\.json)\..+\.claim$/.exec(name)
      if (!match) continue
      const file = join(this.dir, name)
      // active 里记的是原名（this.file），claim 路径永远不在里面；
      // 要对原名判断，否则正被本进程删除中的记录会被抢回去。
      const original = join(this.dir, match[1])
      if (active.has(original)) continue
      try {
        const record = JSON.parse(await readFile(file, 'utf8'))
        if (record?.bot !== this.record.bot) continue
        const claimedAt = Number(record.claimAt ?? 0)
        // claimAt 在 rename 之后才写：窗口期里没有 claimAt 的 claim 属于正在干活的
        // 进程，不能立刻回收。退回 claim 文件 mtime 起算，同样要求满 10 分钟。
        const since = claimedAt > 0 ? claimedAt : (await stat(file)).mtimeMs
        if (Date.now() - since < CLAIM_GRACE_MS) continue
        // 原位置已经有新记录（同一个 local_id 被重新用上）时不能覆盖它，
        // 否则那条正在使用的清理记录会被这条孤儿冲掉。
        try { await stat(original); continue } catch (error) { if (error.code !== 'ENOENT') continue }
        await rename(file, original)
      } catch { /* 别人先收了 */ }
    }
  }

  async observe(event, data) {
    if (event !== 'SSE_ACK') return
    const meta = data.ack_client_meta
    if (meta?.local_conversation_id !== this.record.localId) {
      throw new ProviderError('豆包确认的临时会话与本次请求不匹配。', 502, 'conversation_ownership_error')
    }
    const id = String(meta.conversation_id ?? '')
    if (!/^[1-9]\d*$/.test(id)) return
    if (this.record.conversationId && this.record.conversationId !== id) {
      throw new ProviderError('豆包返回了多个临时会话标识。', 502, 'conversation_ownership_error')
    }
    if (!this.record.conversationId) {
      this.record.conversationId = id
      await this.persist()
    }
  }

  async deferCleanup() {
    if (!this.started) return
    this.deferred = true
    this.record.cleanupAfter = Date.now() + DEFERRED_CLEANUP_MS
    this.record.retry = true
    await this.persist()
    active.delete(this.file)
    // 截止后自己删，别指望用户还会再发一次请求触发 begin() 的补扫。
    // unref()：定时器不能把关掉的插件进程吊住。
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.expire().catch(() => { /* 下一轮 begin() 补扫 */ })
      }, Math.max(0, this.record.cleanupAfter - Date.now()))
      this.timer.unref?.()
    }
  }

  /**
   * 延迟到期后的清理。与 begin() 的补扫共用同一套原子领取：
   * rename 到 .claim 只有一个执行者能成功，另一边拿到 ENOENT 直接离场，不会双删。
   */
  async expire() {
    if (!this.started) return
    const claim = `${this.file}.${process.pid}.${randomUUID()}.claim`
    try { await rename(this.file, claim) } catch { return /* 已被 begin() 别人领走 */ }
    let record
    try {
      record = JSON.parse(await readFile(claim, 'utf8'))
      if (!Number.isFinite(record.cleanupAfter) || record.cleanupAfter > Date.now()) {
        // 不该发生（deferCleanup 之后记录不会再前移截止时间）；保守起见放回去
        await rename(claim, this.file).catch(() => {})
        return
      }
      await removeOwned(this.session, record)
      await unlink(claim)
    } catch {
      try { await writeFile(claim, JSON.stringify(record ?? this.record), { mode: 0o600 }) } catch { /* 目录不可写 */ }
      try { await rename(claim, this.file) } catch { /* 留给人工排查 */ }
    } finally {
      active.delete(this.file)
    }
  }

  async finish(originalError) {
    if (!this.started) return
    // 已经延迟清理的记录不能再被删除：调用方（chat.mjs 的顶层 catch）可能在
    // tracked 的 finally 之后又调一次 finish，那会把刚延后的会话立刻删掉。
    // 只看 this.deferred 而不看 cleanupAfter：后者是绝对时间，超过截止时间后
    // 再调用 finish 仍然要删，不能因为字段存在就跳过。
    if (this.deferred) {
      active.delete(this.file)
      return
    }
    this.cleanup ??= (async () => {
      try {
        await removeOwned(this.session, this.record)
        await unlink(this.file)
      } catch (cause) {
        this.record.retry = true
        try { await this.persist() } catch { /* 目录不可写时只能放弃 */ }
        // 清理失败不该把已经拿到的回复变成错误，用户侧只关心内容（尤其是
        // 跑了几小时的任务）。记录已带 retry，下次 begin() 会补删。
        console.warn(`[doubao] 临时会话清理失败（id=${this.record.localId}）：${cause?.message ?? cause}`)
        void originalError
      } finally {
        active.delete(this.file)
      }
    })()
    return this.cleanup
  }
}
